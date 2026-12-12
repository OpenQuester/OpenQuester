import { expect, test } from "@playwright/test";

test("keeps rejected Discord frames and launch parameters out of diagnostics", async ({ page }) => {
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  await page.route("**/v1/auth/settings", (route) =>
    route.fulfill({
      json: {
        oauthProviders: [{ provider: "discord", clientId: "123" }],
        discordActivity: { urlMappings: [] },
      },
    }),
  );
  await page.goto(
    "/discord?frame_id=frame&instance_id=instance&platform=desktop&code=private-code",
  );
  await expect.poll(() => logs).toContain("[OpenQuester Activity] handshake");

  // The SDK logs the entire frame by default when it cannot parse a response.
  await page.evaluate(() => {
    const frame = { cmd: "AUTHENTICATE", data: { access_token: "private-token" } };
    window.dispatchEvent(
      new MessageEvent("message", { origin: location.origin, data: [1, frame] }),
    );
    console.info("fixture processed");
  });
  await expect.poll(() => logs).toContain("fixture processed");
  expect(logs.join("\n")).not.toMatch(/private-code|private-token|Failed to parse|Missing nonce/);
});
