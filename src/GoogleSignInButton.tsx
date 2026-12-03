import { useEffect, useRef, useState } from "react";
import { api, ApiError, DEMO, getSession, sameSession } from "./api";
import { ErrorBox } from "./components";

type GoogleClient = {
  accounts: { id: {
    initialize(options: { client_id: string; nonce: string; ux_mode: "popup"; auto_select: false; button_auto_select: false; callback: (result: { credential: string }) => void }): void;
    renderButton(element: HTMLElement, options: { theme: "outline"; size: "large"; text: "continue_with"; width: number }): void;
  } };
};
declare global { interface Window { google?: GoogleClient } }
let script: Promise<void> | undefined;
let providers: ReturnType<typeof api.providers> | undefined;
export function getGoogleConfiguration() {
  return providers ??= api.providers().catch(error => { providers = undefined; throw error; });
}
function loadGoogle() {
  if (window.google) return Promise.resolve();
  return script ??= new Promise<void>((resolve, reject) => {
    const element = document.createElement("script");
    element.src = "https://accounts.google.com/gsi/client";
    element.async = true;
    const timer = window.setTimeout(() => { element.remove(); script = undefined; reject(new Error("Google sign-in did not load. Please try again.")); }, 10000);
    element.onload = () => { window.clearTimeout(timer); resolve(); };
    element.onerror = () => { window.clearTimeout(timer); element.remove(); script = undefined; reject(new Error("Google sign-in is unavailable. Please try again.")); };
    document.head.append(element);
  });
}

type Props = {
  purpose: "signin" | "signup" | "link" | "password";
  currentPassword?: string;
  newPassword?: string;
  confirmation?: string;
  onVerifyingChange?: (verifying: boolean) => void;
  onSuccess: (result: { verificationRequired: boolean }) => void | Promise<void>;
};

export function GoogleSignInButton(props: Props) {
  const container = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (DEMO) return;
    let active = true;
    let pending = false;
    // Bind the callback before opening Google, not only when its response arrives.
    // A replacement session during the popup must not authorize this old operation.
    const initiatingSession = getSession();
    const requireInitiatingSession = () => {
      if (!sameSession(initiatingSession, getSession()))
        throw new ApiError(409, "Your sign-in session changed. Start Google verification again from your current account.");
    };
    const element = container.current!;
    setError(undefined);
    void (async () => {
      // A missing/disabled provider never affects existing password authentication.
      const config = await getGoogleConfiguration().catch(() => null);
      if (!active || !config?.google.enabled || !config.google.clientId) return;
      setEnabled(true);
      requireInitiatingSession();
      const p = current.current;
      const challenge = p.purpose === "link" ? await api.googleLinkChallenge(p.currentPassword || "")
        : p.purpose === "password" ? await api.googlePasswordChallenge() : await api.googleChallenge(p.purpose);
      await loadGoogle();
      if (!active) return;
      requireInitiatingSession();
      window.google!.accounts.id.initialize({
        client_id: config.google.clientId, nonce: challenge.nonce, ux_mode: "popup", auto_select: false, button_auto_select: false,
        callback: result => {
          if (!active || pending) return;
          pending = true; setBusy(true); setError(undefined);
          current.current.onVerifyingChange?.(true);
          void (async () => {
            requireInitiatingSession();
            const latest = current.current;
            let response = { verificationRequired: false };
            if (latest.purpose === "link") await api.googleLink(challenge.attemptId, result.credential);
            else if (latest.purpose === "password") await api.googleSetPassword(challenge.attemptId, result.credential, latest.newPassword || "", latest.confirmation || "");
            else response = await api.googleSignIn(challenge.attemptId, result.credential, () => active);
            if (!active) return;
            if (latest.purpose === "link" || latest.purpose === "password") requireInitiatingSession();
            await latest.onSuccess(response);
          })().catch(cause => { if (active) setError(cause); }).finally(() => {
            pending = false;
            if (active) { setBusy(false); current.current.onVerifyingChange?.(false); }
          });
        },
      });
      element.replaceChildren();
      window.google!.accounts.id.renderButton(element, { theme: "outline", size: "large", text: "continue_with", width: Math.min(400, Math.max(200, element.clientWidth || 260)) });
    })().catch(cause => { if (active) setError(cause); });
    return () => { active = false; element.replaceChildren(); };
  }, [props.purpose, retry]);
  return <div className="google-auth" hidden={!enabled}>
    <div ref={container} aria-label="Google sign-in" aria-disabled={busy} style={{ pointerEvents: busy ? "none" : undefined }} />
    {busy && <p role="status">Verifying your Google account…</p>}
    <ErrorBox error={error} />
    {error != null && <button className="text-link" type="button" disabled={busy} onClick={() => setRetry(value => value + 1)}>Try Google again</button>}
  </div>;
}
