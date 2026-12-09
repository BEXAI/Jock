// Whether chat requires sign-in. Shared by the browser and the server, so both read the same rule.
// Defaults to open (no sign-in required) so the workspace works immediately with server API keys.
// Set NEXT_PUBLIC_REQUIRE_AUTH="true" and rebuild to enforce sign-in.
export function requiresAuth(): boolean {
  return process.env.NEXT_PUBLIC_REQUIRE_AUTH === "true";
}
