import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ApiError } from "./api";
import { ErrorBox } from "./components";
import { useHotel } from "./context";
import { passwordErrors } from "./stay";
import { GoogleSignInButton, getGoogleConfiguration } from "./GoogleSignInButton";

export function GoogleAccountSecurity({ security, onChange, loginPath = "/login" }: {
  security: { hasPassword: boolean; googleLinked: boolean };
  onChange: () => void;
  loginPath?: string;
}) {
  const { logout, notify } = useHotel();
  const navigate = useNavigate();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [ready, setReady] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<unknown>();
  const [available, setAvailable] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    void getGoogleConfiguration().then(config => { if (active) setAvailable(config.google.enabled); }).catch(() => { if (active) setAvailable(false); });
    return () => { active = false; };
  }, []);
  if (security.googleLinked && security.hasPassword) return <div className="info-note">Google is connected. You can sign in with Google or your password.</div>;
  const setup = !security.hasPassword;
  if (!available) return setup ? <p className="info-note">This account uses Google. Google reauthentication must be available to set a local password.</p> : null;
  return <div className="account-security-panel">
    <h3>{setup ? "Set a password" : "Connect Google"}</h3>
    <p>{setup ? "You currently sign in with Google. Verify that Google account again to add a local password. Public password recovery cannot add one." : "Verify your current password, then choose the Google account you want to connect."}</p>
    <ErrorBox error={error} />
    {!ready ? <form className="profile-form" onSubmit={event => {
      event.preventDefault(); setError(undefined);
      const issue = setup ? passwordErrors(password) || (password !== confirmation ? "Your new passwords do not match." : "") : (!current ? "Enter your current password." : "");
      if (issue) { setError(new ApiError(400, issue)); return; }
      setReady(true);
    }}>
      {setup ? <>
        <label className="form-field">New password<input type="password" autoComplete="new-password" required value={password} onChange={event => setPassword(event.target.value)} /></label>
        <label className="form-field">Confirm new password<input type="password" autoComplete="new-password" required value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
      </> : <label className="form-field">Current password<input type="password" autoComplete="current-password" required value={current} onChange={event => setCurrent(event.target.value)} /></label>}
      <button className="button gold" type="submit">{setup ? "Set password with Google" : "Verify password to connect Google"}</button>
    </form> : <>
      {setup && <p className="info-note">Your password has not been created yet. Continue with the Google account linked to this profile to confirm it. After success, you will be signed out and asked to sign in again.</p>}
      <GoogleSignInButton purpose={setup ? "password" : "link"} currentPassword={current} newPassword={password} confirmation={confirmation} onVerifyingChange={setVerifying} onSuccess={() => {
        setCurrent(""); setPassword(""); setConfirmation(""); setReady(false); setVerifying(false);
        if (setup) { logout(); notify("Password added. Sign in again to continue."); navigate(loginPath, { replace: true, state: { passwordAdded: true } }); }
        else { notify("Google is connected to your account."); onChange(); }
      }} />
      <button className="text-link" type="button" disabled={verifying} onClick={() => setReady(false)}>Back to account security</button>
    </>}
  </div>;
}
