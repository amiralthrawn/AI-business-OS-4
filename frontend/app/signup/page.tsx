import { SignupClosed, SignupGate } from "@/components/auth/AuthForms";
import { API_URL } from "@/lib/api";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const mode = await fetch(`${API_URL}/auth/mode`, { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return mode && mode.signup_enabled === false ? <SignupClosed /> : <SignupGate />;
}
