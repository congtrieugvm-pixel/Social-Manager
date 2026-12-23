// The Worker's entry point: the OpenNext app, except /api/video*, which goes straight to the
// social-manager-video Worker. Video bytes must not pass through Next (a Free-plan request has
// 10 ms of CPU); forwarded here, they stream through without touching any code.
import app from "./.open-next/worker.js";

export * from "./.open-next/worker.js";

const entry = {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/video" || pathname.startsWith("/api/video/")) return env.VIDEO_STORE.fetch(request);
    return app.fetch(request, env, ctx);
  },
};
export default entry;
