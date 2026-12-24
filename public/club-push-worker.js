// Club group notifications only. It handles a push and a tap on it, and nothing else: no fetch handler and
// no stored copies of any page, so the installed app still keeps nothing on the device.
self.addEventListener("push", (event) => {
  let groupId = "";
  try {
    groupId = String(event.data.json().groupId || "");
  } catch {
    groupId = "";
  }
  event.waitUntil(self.registration.showNotification("Club groups", {
    body: "There is something new in a club group.",
    tag: "club-group-" + groupId,
    data: { path: groupId ? "/account/groups/" + encodeURIComponent(groupId) : "/account/groups" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = (event.notification.data && event.notification.data.path) || "/account/groups";
  event.waitUntil(self.clients.openWindow(path));
});
