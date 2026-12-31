
const N8N_WEBHOOK =
  "https://razon-flows.app.n8n.cloud/webhook/lead-rescue-intake-v1";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Website pages continue to be served normally.
    if (url.pathname !== "/api/lead") {
      return env.ASSETS.fetch(request);
    }

    if (request.method !== "POST") {
      return Response.json(
        { message: "Method not allowed." },
        { status: 405, headers: { Allow: "POST" } }
      );
    }

    if (!request.headers.get("content-type")?.includes("application/json")) {
      return Response.json(
        { message: "JSON requests only." },
        { status: 415 }
      );
    }

    const length = Number(request.headers.get("content-length") || 0);
    if (length > 16000) {
      return Response.json(
        { message: "Request too large." },
        { status: 413 }
      );
    }

    let lead;

    try {
      const raw = await request.text();

      if (new TextEncoder().encode(raw).length > 16000) {
        return Response.json(
          { message: "Request too large." },
          { status: 413 }
        );
      }

      lead = JSON.parse(raw);
    } catch {
      return Response.json(
        { message: "Invalid request." },
        { status: 400 }
      );
    }

    if (!lead || typeof lead !== "object" || Array.isArray(lead)) {
      return Response.json(
        { message: "Invalid enquiry." },
        { status: 400 }
      );
    }

    // Basic honeypot: quietly discard likely automated submissions.
    if (lead.website) {
      return Response.json(
        { message: "Your enquiry has been received." },
        { status: 202 }
      );
    }

    if (!env.LEAD_RESCUE_KEY) {
      return Response.json(
        { message: "Service temporarily unavailable." },
        { status: 503 }
      );
    }

    try {
      const upstream = await fetch(N8N_WEBHOOK, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-lead-rescue-key": env.LEAD_RESCUE_KEY
        },
        body: JSON.stringify(lead),
        signal: AbortSignal.timeout(15000)
      });

      const responseBody = await upstream.text();

      return new Response(responseBody, {
        status: upstream.status,
        headers: {
          "Content-Type":
            upstream.headers.get("content-type") || "application/json",
          "Cache-Control": "no-store"
        }
      });
    } catch {
      return Response.json(
        { message: "We couldn't process your enquiry. Please try again." },
        { status: 502 }
      );
    }
  }
};
