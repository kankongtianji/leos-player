function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

function validUrl(raw) {
  const u = new URL(raw);

  if (!["http:", "https:"].includes(u.protocol)) {
    throw new Error("只允许 HTTP/HTTPS 地址");
  }

  if (u.username || u.password) {
    throw new Error("不允许包含账号密码的地址");
  }

  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h === "::1" ||
    h === "0.0.0.0" ||
    h.startsWith("127.") ||
    h.startsWith("10.") ||
    h.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    h.startsWith("169.254.")
  ) {
    throw new Error("禁止访问本机或内网地址");
  }

  return u;
}

async function proxy(request) {
  if (request.method !== "POST") {
    return json({ error: "只允许 POST 请求" }, 405);
  }

  try {
    const input = await request.json();
    const raw = input.url;

    if (typeof raw !== "string" || raw.length > 4096) {
      return json({ error: "无效 URL" }, 400);
    }

    const options = input.options || {};
    const method = String(options.method || "GET").toUpperCase();

    if (!["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"].includes(method)) {
      throw new Error("不支持的请求方法");
    }

    let target = validUrl(raw);
    const headers = new Headers();

    for (const [key, value] of Object.entries(options.headers || {})) {
      if (
        typeof value === "string" &&
        !/^(host|connection|content-length|cookie|origin|referer|authorization)$/i.test(key)
      ) {
        headers.set(key, value.slice(0, 2048));
      }
    }

    let body = options.body;

    if (options.form && typeof options.form === "object") {
      body = new URLSearchParams(options.form).toString();
      if (!headers.has("content-type")) {
        headers.set("content-type", "application/x-www-form-urlencoded");
      }
    }

    const controller = new AbortController();
    const timeout = Math.min(Math.max(Number(options.timeout) || 15000, 1000), 25000);
    const timer = setTimeout(() => controller.abort(), timeout);

    try {
      let response;

      for (let hop = 0; hop <= 4; hop++) {
        response = await fetch(target.href, {
          method,
          headers,
          body: ["GET", "HEAD"].includes(method)
            ? undefined
            : typeof body === "string"
              ? body
              : body == null
                ? undefined
                : JSON.stringify(body),
          redirect: "manual",
          signal: controller.signal
        });

        if (![301, 302, 303, 307, 308].includes(response.status)) break;

        if (hop === 4) throw new Error("重定向次数过多");

        const location = response.headers.get("location");
        if (!location) break;

        target = validUrl(new URL(location, target).href);
      }

      const text = await response.text();

      if (text.length > 8_000_000) {
        throw new Error("响应内容过大");
      }

      return json({
        statusCode: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: text
      });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    return json({
      error: error.name === "AbortError"
        ? "请求超时"
        : error.message || "上游请求失败"
    }, 502);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        name: "Leos Player",
        version: "0.3.0"
      });
    }

    if (url.pathname === "/api/proxy") {
      return proxy(request);
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "接口不存在" }, 404);
    }

    return env.ASSETS.fetch(request);
  }
};
