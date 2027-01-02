
const N8N_WEBHOOK =
  "https://razon-flows.app.n8n.cloud/webhook/lead-rescue-intake-v1";

const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const MAX_BODY_BYTES = 16000;

function json(message, status) {
  return Response.json(
    { message },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
      }
    }
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Serve the normal website.
    if (url.pathname !== "/api/lead") {
      return env.ASSETS.fetch(request);
    }

    if (request.method !== "POST") {
      return new Response(
        JSON.stringify({ message: "Method not allowed." }),
        {
          status: 405,
          headers: {
            "Allow": "POST",
            "Content-Type": "application/json",
            "Cache-Control": "no-store"
          }
        }
      );
    }

    // Only accept requests from this website.
    const origin = request.headers.get("Origin");
    if (origin !== url.origin) {
      return json("Request origin not allowed.", 403);
    }

    if (!request.headers.get("content-type")?.includes("application/json")) {
      return json("JSON requests only.", 415);
    }

    const contentLength = Number(
      request.headers.get("content-length") || 0
    );

    if (contentLength > MAX_BODY_BYTES) {
      return json("Request too large.", 413);
    }

    let lead;

    try {
      const raw = await request.text();

      if (new TextEncoder().encode(raw).length > MAX_BODY_BYTES) {
        return json("Request too large.", 413);
      }

      lead = JSON.parse(raw);
    } catch {
      return json("Invalid request.", 400);
    }

    if (!lead || typeof lead !== "object" || Array.isArray(lead)) {
      return json("Invalid enquiry.", 400);
    }

    // Honeypot: quietly discard likely automated submissions.
    if (
      typeof lead.website === "string" &&
      lead.website.trim() !== ""
    ) {
      return Response.json(
        { message: "Your enquiry has been received." },
        {
          status: 202,
          headers: { "Cache-Control": "no-store" }
        }
      );
    }

    if (!env.TURNSTILE_SECRET_KEY || !env.LEAD_RESCUE_KEY) {
      return json("Service temporarily unavailable.", 503);
    }

    const token = lead["cf-turnstile-response"];

    if (
      typeof token !== "string" ||
      token.length < 10 ||
      token.length > 2048
    ) {
      return json(
        "Please complete the security check and try again.",
        400
      );
    }

    // Verify the Turnstile token with Cloudflare.
    const verifyBody = new URLSearchParams({
      secret: env.TURNSTILE_SECRET_KEY,
      response: token
    });

    const clientIp = request.headers.get("CF-Connecting-IP");

    if (clientIp) {
      verifyBody.set("remoteip", clientIp);
    }

    let verification;

    try {
      const verifyResponse = await fetch(TURNSTILE_VERIFY_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: verifyBody,
        signal: AbortSignal.timeout(10000)
      });

      if (!verifyResponse.ok) {
        return json(
          "Security verification is temporarily unavailable.",
          503
        );
      }

      verification = await verifyResponse.json();
    } catch {
      return json(
        "Security verification is temporarily unavailable.",
        503
      );
    }

    if (
      !verification.success ||
      verification.hostname !== url.hostname
    ) {
      return json(
        "Security check failed. Please try again.",
        403
      );
    }

    // Remove security fields before forwarding the enquiry to n8n.
    const {
      "cf-turnstile-response": ignoredTurnstileToken,
      website: ignoredHoneypot,
      ...cleanLead
    } = lead;

    try {
      const upstream = await fetch(N8N_WEBHOOK, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-lead-rescue-key": env.LEAD_RESCUE_KEY
        },
        body: JSON.stringify(cleanLead),
        signal: AbortSignal.timeout(15000)
      });

      const responseBody = await upstream.text();

      return new Response(responseBody, {
        status: upstream.status,
        headers: {
          "Content-Type":
            upstream.headers.get("content-type") ||
            "application/json",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff"
        }
      });
    } catch {
      return json(
        "We couldn't process your enquiry. Please try again.",
        502
      );
    }
  }
};
