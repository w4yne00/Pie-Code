// The product configuration selects the journey before any picker wait.
export async function verifyProviderAccess({ onlineServices, ui, pluginOAuthId, check, runOnline }) {
  if (onlineServices === true) return runOnline();
  if (onlineServices !== false) throw new Error("Expected a boolean onlineServices feature flag");

  await ui.until(() => {
    const custom = document.querySelector('.service-chooser button[data-service-id="custom"]');
    return Boolean(custom && !custom.disabled);
  }, null, "offline custom endpoint picker");

  const result = await ui.run(async (id) => {
    const api = window.piDesktop;
    const channels = api.channels.invoke;
    const start = await api.invoke(channels.providersOauthStart, id);
    const respond = await api.invoke(channels.providersOauthRespond, {
      loginId: "e2e-offline-login", promptId: "e2e-offline-prompt",
    });
    const denied = (reply) => reply?.ok === false && reply.error?.code === "PERMISSION_DENIED";
    return {
      noSignIn: !document.querySelector("[data-subscription-vendor-id], .oauth-dialog"),
      startDenied: denied(start),
      respondDenied: denied(respond),
    };
  }, pluginOAuthId);
  check("offline provider picker offers custom endpoints without OAuth sign-in", result.noSignIn);
  check("offline OAuth start is denied by the host", result.startDenied);
  check("offline OAuth response is denied by the host", result.respondDenied);

  await ui.click(".provider-setup-head button");
  await ui.until(() => !document.querySelector(".provider-setup-overlay"), null, "provider picker to close");
  await ui.click('[data-nav="close-settings"]');
  await ui.until(() => !document.querySelector(".settings-dialog"), null, "Settings dialog to close");
}
