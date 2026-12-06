(() => {
  "use strict";

  const { udemyCourseFromUrl, normalizeCaption } = globalThis.UdemyDual;
  const exportPage = chrome.runtime.getURL("export/export.html");
  const courseIdPattern = /^[1-9]\d{0,14}$/;

  function courseContext(course) {
    // Use explicit page or learning-app metadata, not course IDs on recommendation cards.
    const onLearningPage = location.pathname.startsWith(`/course/${course.slug}/learn/`);
    const learningRoot = document.querySelector("#udemy");
    const candidates = [document.body?.dataset.courseId, document.querySelector('meta[name="udemy-course-id"]')?.content];
    if (onLearningPage) {
      candidates.push(learningRoot?.dataset.courseId);
      const bootstrap = [learningRoot, ...document.querySelectorAll("[data-module-id^='course-taking'][data-module-args]")];
      for (const node of bootstrap) {
        try {
          const args = JSON.parse(node?.dataset.moduleArgs || "null");
          candidates.push(args?.courseId, args?.course?.id);
        } catch { /* Ignore invalid page metadata. */ }
      }
      const ids = new Set(Array.from(document.querySelectorAll("[data-course-id]"), node => node.dataset.courseId)
        .filter(id => courseIdPattern.test(id || "")));
      if (ids.size === 1) candidates.push(...ids);
    }
    const title = normalizeCaption(document.querySelector('meta[property="og:title"]')?.content
      || document.querySelector('[data-purpose="course-header-title"]')?.textContent || "");
    return { courseId: String(candidates.find(id => courseIdPattern.test(id || "")) || ""), title };
  }

  async function apiRequest(path, course) {
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || url.hash || url.username || url.password) return { status: 400 };
    const routes = [
      `/api-2.0/courses/${course.slug}/`,
      /^\/api-2\.0\/courses\/[1-9]\d{0,14}\/(?:cached-)?subscriber-curriculum-items$/,
      /^\/api-2\.0\/users\/me\/subscribed-courses\/[1-9]\d{0,14}\/lectures\/[1-9]\d{0,14}\/$/,
    ];
    if (!routes.some(route => typeof route === "string" ? route === url.pathname : route.test(url.pathname))) {
      return { status: 400 };
    }
    const response = await fetch(url, {
      credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest", "X-Udemy-Snail-Case": "true" },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) return { status: response.status };
    if (!/^application\/json\b/i.test(response.headers.get("Content-Type") || "")) return { status: 502 };
    return { status: response.status, data: await response.json() };
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "COURSE_EXPORT_REQUEST" || sender.id !== chrome.runtime.id
      || sender.url?.split("?")[0] !== exportPage) return false;
    const course = udemyCourseFromUrl(location.href);
    if (!course || message.course !== course.url) {
      respond({ status: 409 });
      return false;
    }
    if (message.path === undefined) {
      respond({ status: 200, data: courseContext(course) });
      return false;
    }
    if (typeof message.path !== "string" || !message.path.startsWith("/api-2.0/") || message.path.length > 2000) return false;
    apiRequest(message.path, course).then(respond, () => respond({ status: 503 }));
    return true;
  });
})();
