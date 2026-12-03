import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, ApiError, DEMO, getSession, sameSession, setToken } from "../api";
import { ErrorBox, Link } from "../components";
import { passwordErrors } from "../stay";
import { useHotel } from "../context";

export function PasswordRecovery({ reset = false, account = false }: { reset?: boolean; account?: boolean }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { notify, auth } = useHotel();
  const initiatingSession = useRef(getSession());
  const active = useRef(true);
  const [step, setStep] = useState<"email" | "code" | "password" | "complete">("email");
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [code, setCode] = useState("");
  const [grant, setGrant] = useState(""); // Recovery authorization stays in memory only.
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState<unknown>();
  const [cooldown, setCooldown] = useState(0);
  const [resendAt, setResendAt] = useState(0);
  const [resent, setResent] = useState(false);

  useEffect(() => () => { active.current = false; }, []);
  useEffect(() => {
    if (!account || !initiatingSession.current) return;
    let current = true;
    void api.account().then(owner => {
      if (current && sameSession(initiatingSession.current, getSession())) setEmail(owner.email);
    }).catch(cause => { if (current) setError(cause); });
    return () => { current = false; };
  }, [account]);
  useEffect(() => {
    if (!sameSession(initiatingSession.current, auth) && step !== "complete") {
      setGrant(""); setCode(""); setPassword(""); setConfirmation("");
    }
  }, [auth, step]);

  useEffect(() => {
    // Old emailed reset links never authorize the new flow. Clear their secrets.
    if (reset && location.search) window.history.replaceState(window.history.state, "", location.pathname);
  }, [reset, location.search, location.pathname]);
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown(Math.max(0, Math.ceil((resendAt - Date.now()) / 1000))), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown, resendAt]);
  useEffect(() => {
    if (step !== "complete" || auth) return;
    const timer = window.setTimeout(() => { if (!getSession()) navigate("/login", { replace: true }); }, 2000);
    return () => window.clearTimeout(timer);
  }, [step, navigate, auth]);

  function requireCurrentSession(allowSignedOut = false) {
    if (!active.current || (!sameSession(initiatingSession.current, getSession()) && !(allowSignedOut && !getSession()))
      || (account && !initiatingSession.current))
      throw new ApiError(409, "Your account session changed or expired. Restart recovery to continue.");
  }

  async function perform(action: () => Promise<void>) {
    if (pending.current || DEMO) return;
    pending.current = true; setBusy(true); setError(undefined);
    try { requireCurrentSession(); await action(); } catch (cause) { if (active.current) setError(cause); }
    finally { pending.current = false; if (active.current) setBusy(false); }
  }
  async function requestCode() {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new ApiError(400, "Enter a valid email address.");
    const result = account ? await api.requestAccountRecovery() : await api.forgotPassword(email.trim());
    requireCurrentSession();
    setChallengeId(result.challengeId); setCooldown(result.resendAfterSeconds); setResendAt(Date.now() + result.resendAfterSeconds * 1000);
    setCode(""); setGrant(""); setStep("code");
  }
  function startAgain() {
    setStep("email"); setGrant(""); setCode(""); setPassword(""); setConfirmation(""); setError(undefined);
  }
  if (step !== "complete" && ((account && !auth) || !sameSession(initiatingSession.current, auth))) return <section className="container prose section-pad recovery-flow">
    <h1>Restart account recovery.</h1>
    <p className="info-note" role="alert">Your account session changed or expired. No recovery proof will be submitted for the new session. Restart from your account settings, or use public password recovery.</p>
    <p><Link to="/profile">Back to account settings</Link></p>
    <p><Link to="/forgot-password">Open public password recovery</Link></p>
  </section>;
  return <section className="container prose section-pad recovery-flow">
    <div className="eyebrow">ACCOUNT SUPPORT</div>
    <h1>{step === "email" ? "Let’s get you back in." : step === "code" ? "Check your email." : step === "password" ? "Choose a new password." : "Your password is updated."}</h1>
    {DEMO && <p className="info-note">Password recovery is disabled in this design preview.</p>}
    {reset && step === "email" && <p className="info-note">Password recovery now uses an email verification code. Request a code to continue.</p>}
    <ErrorBox error={error} />
    {account && step !== "complete" && <label className="form-field" htmlFor="recovery-account-email">Registered email address
      <input id="recovery-account-email" type="email" autoComplete="email" readOnly value={email} />
    </label>}
    {step === "email" && <>
      <p>{account ? "Recover the password for your signed-in account. Your registered email is fixed for this recovery." : "Enter your account email to request a password recovery code. If you sign in only with Google, use Google to sign in."}</p>
      <form className="auth-form" noValidate onSubmit={event => { event.preventDefault(); void perform(requestCode); }}>
        {!account && <label className="form-field" htmlFor="recovery-email">Email address
          <input id="recovery-email" type="email" autoComplete="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} />
        </label>}
        <button className="button gold" disabled={busy || DEMO || (account && !email)}>{busy ? "Please wait…" : "Send verification code"}</button>
      </form>
    </>}
    {step === "code" && <>
      <p className="info-note" role="status">If this address is eligible for password recovery, a verification code has been requested. Check your inbox and spam folder.</p>
      <p>Enter the six-digit code. Codes expire 10 minutes after issue. A new code replaces the previous code.</p>
      <form className="auth-form" noValidate onSubmit={event => { event.preventDefault(); void perform(async () => {
        if (!/^\d{6}$/.test(code)) throw new ApiError(400, "Enter the six-digit verification code.");
        const result = account ? await api.verifyAccountRecovery(challengeId, code) : await api.verifyRecoveryCode(challengeId, code);
        requireCurrentSession();
        setGrant(result.recoveryToken); setCode(""); setStep("password");
      }); }}>
        <label className="form-field" htmlFor="recovery-code">Verification code
          <input id="recovery-code" type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code}
            onChange={event => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))} />
        </label>
        <button className="button gold" disabled={busy || DEMO}>{busy ? "Verifying…" : "Verify code"}</button>
      </form>
      <p><button className="button outline" type="button" disabled={busy || cooldown > 0 || DEMO} onClick={() => void perform(async () => {
        await requestCode(); setResent(true);
      })}>{cooldown > 0 ? `Resend code in ${cooldown}s` : "Resend code"}</button></p>
      {resent && <p role="status">A fresh code has been requested if this address is eligible.</p>}
      {!account && <button className="text-link" type="button" disabled={busy} onClick={startAgain}>Use another email</button>}
    </>}
    {step === "password" && <>
      <p>Your code has been verified. Complete your reset within five minutes.</p>
      <form className="auth-form" noValidate onSubmit={event => { event.preventDefault(); void perform(async () => {
        const issue = passwordErrors(password);
        if (issue || password !== confirmation) throw new ApiError(400, issue || "Your new passwords do not match.");
        const session = getSession();
        if (account) await api.resetAccountPassword(grant, password, confirmation);
        else await api.resetPassword(grant, password, confirmation);
        requireCurrentSession(true);
        if ((account || session?.email?.toLowerCase() === email.trim().toLowerCase()) && sameSession(getSession(), session)) setToken(null);
        setGrant(""); setPassword(""); setConfirmation(""); setStep("complete");
        notify(getSession() ? "Password updated. Your current account remains signed in." : "Password updated. Sign in with your new password.");
      }); }}>
        <label className="form-field" htmlFor="recovery-new-password">New password
          <input id="recovery-new-password" type="password" autoComplete="new-password" required value={password} onChange={event => setPassword(event.target.value)} />
        </label>
        <p className="fine-print">At least 6 characters, with uppercase and lowercase letters, a number and a symbol.</p>
        <label className="form-field" htmlFor="recovery-confirm-password">Confirm new password
          <input id="recovery-confirm-password" type="password" autoComplete="new-password" required value={confirmation} onChange={event => setConfirmation(event.target.value)} />
        </label>
        <button className="button gold" disabled={busy || DEMO}>{busy ? "Updating…" : "Reset password"}</button>
      </form>
      <p><button className="text-link" type="button" disabled={busy} onClick={startAgain}>Request a new code</button></p>
    </>}
    {step === "complete" && <p className="info-note" role="status">{auth ? "The recovered account’s password has been changed. Your current account remains signed in." : "Your password has been changed. Redirecting you to sign in…"}</p>}
    <p><Link to={auth ? "/profile" : "/login"}>{auth ? "Back to account settings" : "Back to sign in"}</Link></p>
  </section>;
}
