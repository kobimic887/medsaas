import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AuthShell } from "@/components/AuthShell";
import { EMPTY_ORDER_CONTACT, OrderAddresses, isOrderAddressesBlank } from "@/components/OrderAddresses";
import { useAuth } from "@/context/auth";
import { useBranding } from "@/hooks/useBranding";
import { API_CONFIG } from "@/utils/constants";

const AUTH_FETCH_TIMEOUT_MS = 15_000;

const ErrorIcon = () => (
  <svg aria-hidden="true" className="h-4 w-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
  </svg>
);

const CheckIcon = () => (
  <svg aria-hidden="true" className="h-4 w-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
  </svg>
);

const Spinner = () => (
  <svg aria-hidden="true" className="h-4 w-4 animate-spin" viewBox="0 0 24 24">
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
  </svg>
);

const PASSWORD_CHECKS = [
  { id: "length", label: "8+ characters", test: (value) => value.length >= 8 },
  { id: "upper", label: "Uppercase", test: (value) => /[A-Z]/.test(value) },
  { id: "lower", label: "Lowercase", test: (value) => /[a-z]/.test(value) },
  { id: "digit", label: "Number", test: (value) => /\d/.test(value) },
  { id: "special", label: "Special (!@#$...)", test: (value) => /[^A-Za-z0-9]/.test(value) },
];

export function SignUp() {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [organization, setOrganization] = useState("");
  const [addresses, setAddresses] = useState({ billing: { ...EMPTY_ORDER_CONTACT }, shipping: { ...EMPTY_ORDER_CONTACT } });
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const requestControllerRef = useRef(null);
  const requestTimeoutRef = useRef(null);
  const { platformName } = useBranding();
  const { login } = useAuth();
  const navigate = useNavigate();

  useEffect(() => () => {
    requestControllerRef.current?.abort();
    window.clearTimeout(requestTimeoutRef.current);
  }, []);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (loading) return;

    setError("");
    setSuccess(false);
    const organizationName = organization.trim();
    if (!organizationName) {
      setError("Organization is required");
      return;
    }

    requestControllerRef.current?.abort();
    window.clearTimeout(requestTimeoutRef.current);
    const controller = new AbortController();
    requestControllerRef.current = controller;
    let timedOut = false;
    requestTimeoutRef.current = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, AUTH_FETCH_TIMEOUT_MS);
    setLoading(true);

    try {
      const response = await fetch(API_CONFIG.buildApiUrl("/signup"), {
        method: "POST",
        headers: { "Content-Type": "application/json", accept: "*/*" },
        body: JSON.stringify({
          username: username.trim(),
          password,
          email: email.trim(),
          organization: organizationName,
          // Optional: omitted entirely unless the user filled something in.
          ...(isOrderAddressesBlank(addresses) ? {} : { addresses }),
        }),
        signal: controller.signal,
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Signup failed");

      if (data.token && data.user) {
        const loginResult = login(data.user, data.token);
        if (!loginResult.success) {
          throw new Error(loginResult.error || "Your account was created, but sign-in failed");
        }
        navigate("/dashboard/simulation");
        return;
      }

      setSuccess(true);
    } catch (err) {
      if (err.name === "AbortError") {
        if (timedOut) setError("Request timed out. Please try again.");
        return;
      }
      setError(err.message || "Signup failed");
    } finally {
      window.clearTimeout(requestTimeoutRef.current);
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
        setLoading(false);
      }
    }
  };

  const title = `Create your ${platformName} account`;
  const subtitle = "One personal customer login per signup. Your organization is saved on your business profile for orders and support.";

  return (
    <AuthShell title={title} subtitle={subtitle}>
      <form className="cb-auth-form" onSubmit={handleSubmit} aria-busy={loading}>
        <div className="cb-auth-field">
          <label className="cb-auth-label" htmlFor="signup-email">Email</label>
          <input
            id="signup-email"
            className="cb-auth-input"
            type="email"
            autoComplete="email"
            placeholder="you@lab.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>

        <div className="cb-auth-field">
          <label className="cb-auth-label" htmlFor="signup-username">Username</label>
          <input
            id="signup-username"
            className="cb-auth-input"
            type="text"
            autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            placeholder="Your username"
            aria-describedby="signup-username-help"
            minLength={3} maxLength={64}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
          <p id="signup-username-help" className="cb-auth-help">
            Use 3–64 letters (A–Z), numbers, dots, underscores or hyphens.
          </p>
        </div>

        <div className="cb-auth-field">
          <label className="cb-auth-label" htmlFor="signup-password">Password</label>
          <div className="cb-auth-input-wrap">
            <input
              id="signup-password"
              className="cb-auth-input cb-auth-input-with-toggle"
              type={showPassword ? "text" : "password"}
              autoComplete="new-password"
              placeholder="••••••••"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={8}
              required
              aria-describedby="signup-password-help"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-pressed={showPassword}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="cb-auth-password-toggle"
            >
              {showPassword ? "Hide" : "Show"}
            </button>
          </div>
          <p id="signup-password-help" className="cb-auth-help">
            At least 8 characters with uppercase, lowercase, a digit, and a special character such as !, @, # or $.
          </p>
          {password.length > 0 && (
            <ul className="cb-password-checklist" aria-label="Password requirements">
              {PASSWORD_CHECKS.map((rule) => {
                const met = rule.test(password);
                return (
                  <li key={rule.id} className={met ? "cb-password-rule cb-password-rule-met" : "cb-password-rule"}>
                    <span aria-hidden="true">{met ? "✓" : "○"}</span>
                    <span>{rule.label}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="cb-auth-field">
          <label className="cb-auth-label" htmlFor="signup-company">Organization</label>
          <input
            id="signup-company"
            className="cb-auth-input"
            type="text"
            autoComplete="organization"
            placeholder="Your company or institution"
            value={organization}
            onChange={(event) => setOrganization(event.target.value)}
            required
            aria-describedby="signup-organization-help"
          />
          <p id="signup-organization-help" className="cb-auth-help">
            Used for your business profile on orders and invoices. Each signup creates one personal login with 50 starter credits.
          </p>
        </div>

        <details className="cb-auth-field cb-auth-details">
          <summary className="cb-auth-label cursor-pointer rounded py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-400">
            Billing &amp; shipping addresses (optional)
          </summary>
          <p className="cb-auth-help mt-1 mb-3">
            Saved privately to prefill compound orders. You can also enter them at checkout.
          </p>
          <OrderAddresses value={addresses} onChange={setAddresses} required={false} />
        </details>

        {error && (
          <div className="cb-auth-error" role="alert">
            <ErrorIcon />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div className="cb-auth-notice" role="status">
            <CheckIcon />
            <span>{platformName} account created. You can now sign in.</span>
          </div>
        )}

        <button type="submit" className="cb-auth-submit" disabled={loading}>
          {loading ? (
            <span className="flex items-center justify-center gap-2"><Spinner /> Creating account...</span>
          ) : "Create account"}
        </button>
      </form>

      <div className="cb-auth-footer">
        <span className="text-slate-300">Already have an account?</span>{" "}
        <Link to="/auth/sign-in" className="cb-auth-link font-semibold">
          Sign in
        </Link>
      </div>
    </AuthShell>
  );
}

export default SignUp;
