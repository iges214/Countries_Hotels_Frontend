import { useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { api, ApiError, DEMO } from "../api";
import { ErrorBox, Link } from "../components";
import { safeReturn } from "../stay";

export function EmailVerification() {
  const location = useLocation();
  const confirm = location.pathname === "/verify-email";
  const inbox = location.pathname === "/check-email";
  const expired = location.pathname === "/verification-expired";
  const returnTo = safeReturn(new URLSearchParams(location.search).get("returnTo"));
  const [credentials] = useState(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    return { userId: params.get("userId") || "", token: params.get("token") || "" };
  });
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [sent, setSent] = useState(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<unknown>();
  const [validation, setValidation] = useState("");
  const incomplete = confirm && (!credentials.userId || !credentials.token);
  const login = "/login?returnTo=" + encodeURIComponent(returnTo);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting.current || DEMO) return;
    setError(undefined);
    setValidation("");
    if (!confirm && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setValidation("Enter a valid email address.");
      return;
    }
    if (confirm && incomplete) return;
    submitting.current = true;
    setBusy(true);
    try {
      if (confirm) {
        await api.confirmEmail(credentials.userId, credentials.token);
        // Remove the secret from browser history only after a successful POST.
        window.history.replaceState(window.history.state, "", location.pathname + location.search);
        setComplete(true);
      } else {
        await api.resendVerification(email.trim());
        setSent(true);
      }
    } catch (cause) {
      setError(cause);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="container prose section-pad">
      <div className="eyebrow">YOUR IGES ACCOUNT</div>
      <h1>{complete ? "Your email is verified." : confirm ? "Verify your email." : inbox ? "Check your inbox." : "Request a fresh verification email."}</h1>
      {DEMO && <p className="info-note">Email verification is disabled in this design preview.</p>}
      {complete ? <>
        <p className="info-note" role="status">Your email has been verified. You can now sign in and continue your stay.</p>
        <Link className="button gold" to={login}>Sign in</Link>
      </> : <>
        {inbox && <p>Your account has been created. Check your inbox and spam folder for a verification link before signing in. If it has not arrived, request another below.</p>}
        {expired && <p className="info-note" role="alert">Your verification link may have expired. Request a fresh link below.</p>}
        {incomplete ? <p className="info-note" role="alert">This verification link is incomplete. Request a fresh link to continue.</p> :
          confirm && <p>Select Verify email below to confirm your address. Opening this page does not verify your account.</p>}
        {!confirm && !inbox && <p>Enter your account email. If it needs verification, we’ll request a fresh link. Already verified? You can sign in normally.</p>}
        <ErrorBox error={error} />
        {validation && <p className="field-summary" role="alert">{validation}</p>}
        {sent ? <p className="info-note" role="status">If this account needs verification, a verification email has been requested. Check your inbox and spam folder. Please wait before requesting another.</p> : !incomplete && (
          <form className="auth-form" onSubmit={submit} noValidate>
            {!confirm && <label className="form-field" htmlFor="verification-email">Email address
              <input id="verification-email" name="email" type="email" autoComplete="email" maxLength={254} value={email} onChange={event => setEmail(event.target.value)} />
            </label>}
            <button className="button gold" type="submit" disabled={busy || DEMO}>{busy ? "Please wait…" : confirm ? "Verify email" : "Send verification email"}</button>
          </form>
        )}
        <p>{confirm && <><Link to={"/resend-verification?returnTo=" + encodeURIComponent(returnTo)}>Request a fresh link</Link>{" · "}</>}<Link to={login}>Back to sign in</Link></p>
        {error instanceof ApiError && error.status === 429 && <p className="fine-print">Please wait before trying again. Sending limits protect your inbox.</p>}
      </>}
    </section>
  );
}
