// ADR-0124: the service worker of browser notifications. It only shows what the API pushed, a generic line ("Atlas
// needs your approval in #weekly-sync") with the path to open, and opens it on a click. It caches nothing.

self.addEventListener("push", (event) => {
  let message = { title: "Agora", body: "Something needs you.", url: "/waiting", tag: "agora" };
  try {
    message = { ...message, ...event.data.json() };
  } catch (error) {
    // A push without a readable payload still says something needs the person.
    console.warn("push without a readable payload", error instanceof Error ? error.name : "unknown");
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      tag: message.tag,
      icon: "/agora-icon.png",
      badge: "/favicon-32.png",
      data: { url: message.url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = typeof event.notification.data?.url === "string" ? event.notification.data.url : "/waiting";
  // Only a path of this origin is opened, whatever the payload says: "//host" would be another origin.
  const target = new URL(path, self.location.origin);
  const url =
    path.startsWith("/") && target.origin === self.location.origin
      ? target.href
      : new URL("/waiting", self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) return open.focus().then((client) => client.navigate(url));
      return self.clients.openWindow(url);
    }),
  );
});
