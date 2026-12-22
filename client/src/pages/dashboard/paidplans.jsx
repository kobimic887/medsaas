import { useAuth } from "@/context/auth";
import { useEffect, useRef, useState } from "react";
import {
  Card,
  CardBody,
  Typography,
  Button,
  Alert,
  Spinner,
} from "@material-tailwind/react";
import { CheckIcon, XMarkIcon, CheckCircleIcon } from "@heroicons/react/24/outline";
import { API_CONFIG, getAuthToken } from "@/utils/constants";
import { TOKEN_PLANS } from "@/utils/tokenPlans";
import { notifyCreditsChanged } from "@/utils/sessionQueues";

const PLANS_FETCH_TIMEOUT_MS = 15_000;

const formatPerCredit = (plan) => {
  if (!plan.price || !plan.credits) return null;
  return `$${(plan.price / plan.credits).toFixed(2)} / credit`;
};

export function PaidPlans() {
  const { user } = useAuth();
  const [loadingPlan, setLoadingPlan] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState(''); // 'success' or 'error'
  const [trialClaimed, setTrialClaimed] = useState(false);
  // Balance on return from Stripe, while the webhook has yet to add the credits.
  const [creditsBeforePayment, setCreditsBeforePayment] = useState(null);
  const requestControllerRef = useRef(null);
  const requestTimeoutRef = useRef(null);
  const requestTimedOutRef = useRef(false);

  const currentCredits = Number.isFinite(Number(user?.simulationTokens))
    ? Number(user.simulationTokens)
    : null;

  // Check for payment success/cancel from URL params
  useEffect(() => {
    const urlParams = new URLSearchParams(window.location.search);
    if (urlParams.get('success')) {
      setMessage('Checkout completed. Stripe is confirming the payment; credits appear after the signed webhook is received.');
      setMessageType('success');
      setCreditsBeforePayment(currentCredits ?? 0);
    } else if (urlParams.get('canceled')) {
      setMessage('Payment was canceled. No charge was made, and you can try again anytime.');
      setMessageType('error');
    }

    if (urlParams.has('success') || urlParams.has('canceled') || urlParams.has('session_id')) {
      urlParams.delete('success');
      urlParams.delete('canceled');
      urlParams.delete('session_id');
      const remainingQuery = urlParams.toString();
      window.history.replaceState(
        {},
        document.title,
        `${window.location.pathname}${remainingQuery ? `?${remainingQuery}` : ''}`,
      );
    }

    return () => {
      window.clearTimeout(requestTimeoutRef.current);
      requestControllerRef.current?.abort();
    };
  }, []);

  // The webhook usually lands within seconds. Ask the navbar to re-read the balance
  // a few times; credits themselves are only ever granted by the server.
  useEffect(() => {
    if (creditsBeforePayment === null) return undefined;
    const timers = [2_000, 5_000, 10_000, 20_000].map((delay) => window.setTimeout(notifyCreditsChanged, delay));
    return () => { for (const timer of timers) window.clearTimeout(timer); };
  }, [creditsBeforePayment]);

  useEffect(() => {
    if (creditsBeforePayment === null || currentCredits === null || currentCredits <= creditsBeforePayment) return;
    setCreditsBeforePayment(null);
    setMessage(`Payment confirmed. You now have ${currentCredits} credits.`);
    setMessageType('success');
  }, [creditsBeforePayment, currentCredits]);

  const plans = TOKEN_PLANS;

  const handlePlanSelection = async (plan) => {
    if (loadingPlan) return;
    requestControllerRef.current?.abort();
    window.clearTimeout(requestTimeoutRef.current);
    const controller = new AbortController();
    requestControllerRef.current = controller;
    requestTimedOutRef.current = false;
    requestTimeoutRef.current = window.setTimeout(() => {
      requestTimedOutRef.current = true;
      controller.abort();
    }, PLANS_FETCH_TIMEOUT_MS);
    setLoadingPlan(plan.name);
    setMessage('');

    try {
      if (plan.name === 'Trial') {
        await claimTrialTokens(controller.signal);
        return;
      }

      const result = await createCheckoutSession(plan, controller.signal);
      if (!result.url) throw new Error('Checkout did not return a redirect URL');
      window.location.assign(result.url);
    } catch (error) {
      if (error.name === 'AbortError') {
        if (requestTimedOutRef.current) {
          setMessage('Request timed out. Please try again.');
          setMessageType('error');
        }
        return;
      }
      setMessage(`Failed to start checkout: ${error.message}`);
      setMessageType('error');
    } finally {
      window.clearTimeout(requestTimeoutRef.current);
      if (requestControllerRef.current === controller) {
        requestControllerRef.current = null;
        setLoadingPlan('');
      }
    }
  };

  const createCheckoutSession = async (plan, signal) => {
    const token = getAuthToken();
    const response = await fetch(API_CONFIG.buildUrl('/create-checkout-session-onetime'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'Authorization': `Bearer ${token}` } : {})
      },
      body: JSON.stringify({ planName: plan.name }),
      signal,
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || 'Failed to create checkout session');
    }
    return payload;
  };

  const claimTrialTokens = async (signal) => {
    try {
      const token = getAuthToken();
      const response = await fetch(API_CONFIG.buildApiUrl('/billing/claim-trial'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { 'Authorization': `Bearer ${token}` } : {})
        },
        signal,
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 409) {
        setTrialClaimed(true);
        throw new Error(data.error || 'Trial tokens have already been claimed');
      }
      if (!response.ok) {
        throw new Error(data.error || 'Failed to claim trial tokens');
      }
      setTrialClaimed(true);
      notifyCreditsChanged();
      setMessage(`Trial activated. ${data.credits} simulation credits were added to your account.`);
      setMessageType('success');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      setMessage(error.message);
      setMessageType('error');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 px-4 py-8 dark:bg-slate-950 sm:py-12">
      <div className="max-w-7xl mx-auto">
        {/* Success/Error Messages */}
        {message && (
          <div className="mb-8" role={messageType === 'error' ? 'alert' : 'status'}>
            <Alert
              color={messageType === 'success' ? 'green' : 'red'}
              icon={messageType === 'success' ? <CheckCircleIcon className="h-5 w-5" /> : <XMarkIcon className="h-5 w-5" />}
              onClose={() => setMessage('')}
              dismissible
            >
              {message}
            </Alert>
          </div>
        )}

        {/* Header Section */}
        <div className="text-center mb-10 sm:mb-14">
          <Typography variant="h1" className="mb-3 text-3xl font-bold text-gray-900 dark:text-slate-50 sm:text-4xl lg:text-5xl">
            Plans &amp; Credits
          </Typography>
          <Typography variant="lead" className="mx-auto mb-6 max-w-3xl text-base text-gray-600 dark:text-slate-300 sm:text-lg">
            Purchase one-time simulation credit packs via Stripe Checkout. There is no recurring subscription.
          </Typography>
          {currentCredits !== null && (
            <div className="inline-flex items-center gap-2 rounded-full border border-slate-200 bg-white px-4 py-1.5 text-sm font-medium text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
              <span>Current balance:</span>
              <span className="font-bold text-slate-900 tabular-nums dark:text-brand-300">
                {currentCredits} credits
              </span>
            </div>
          )}
        </div>

        {/* Demo notice (once, above the grid instead of repeated inside every card) */}
        {user?.demo && (
          <div
            role="status"
            className="mx-auto mb-8 max-w-3xl rounded-xl border border-brand-200 bg-brand-50 px-5 py-4 text-center text-sm text-slate-800 dark:border-brand-800 dark:bg-slate-900 dark:text-slate-200"
          >
            You are viewing a shared demo session. Sign in with a personal account to claim trial credits or buy a credit pack.
          </div>
        )}

        {/* Pricing Cards */}
        <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
          {plans.map((plan) => {
            const perCredit = formatPerCredit(plan);
            const isTrialDone = plan.name === 'Trial' && trialClaimed;
            return (
              <div key={plan.name} className="relative flex">
                <Card className="flex h-full w-full flex-col shadow-lg transition-all duration-300 hover:shadow-xl dark:border dark:border-slate-800 dark:bg-slate-900">
                  <CardBody className="flex h-full flex-col p-6 sm:p-8">
                    <div className="text-center mb-6">
                      <Typography variant="h4" className="mb-2 font-bold text-gray-900 dark:text-slate-100">
                        {plan.name}
                      </Typography>
                      <Typography className="mb-5 min-h-[3rem] text-sm text-gray-600 dark:text-slate-300">
                        {plan.subtitle}
                      </Typography>

                      <div className="mb-3">
                        <div className="flex items-baseline justify-center">
                          <Typography variant="h2" className="text-4xl font-bold text-gray-900 tabular-nums dark:text-slate-100">
                            {plan.price ? `$${plan.price}` : 'Free'}
                          </Typography>
                          {plan.price ? (
                            <Typography className="ml-1.5 text-sm text-gray-500 dark:text-slate-400">one-time</Typography>
                          ) : null}
                        </div>
                        <p className="mt-1 text-xs font-medium text-brand-700 tabular-nums dark:text-brand-300">
                          {plan.credits} simulation credits{perCredit ? ` · ${perCredit}` : ' · one-time claim'}
                        </p>
                      </div>

                      <Typography className="text-sm text-gray-600 dark:text-slate-300">
                        {plan.description}
                      </Typography>
                    </div>

                    <div className="flex-1 space-y-3 mb-8">
                      {plan.features.map((feature, idx) => (
                        <div key={idx} className="flex items-start gap-3">
                          <CheckIcon aria-hidden="true" className="h-5 w-5 text-green-500 mt-0.5 flex-shrink-0" />
                          <Typography className="text-sm text-gray-700 dark:text-slate-200">
                            {feature}
                          </Typography>
                        </div>
                      ))}
                    </div>

                    <div className="mt-auto">
                      {user?.demo ? (
                        <p className="text-center text-xs text-slate-600 dark:text-slate-300">
                          Sign in with a personal account to claim credits or buy a pack.
                        </p>
                      ) : (
                        <>
                          <Button
                            onClick={() => handlePlanSelection(plan)}
                            aria-label={plan.name === 'Trial' ? 'Claim Trial credits' : `Purchase ${plan.name} credit pack`}
                            color={plan.buttonColor}
                            size="lg"
                            className="w-full"
                            variant="outlined"
                            disabled={Boolean(loadingPlan) || isTrialDone}
                          >
                            {loadingPlan === plan.name ? (
                              <div className="flex items-center justify-center">
                                <Spinner className="h-4 w-4 mr-2" />
                                {plan.name === 'Trial' ? 'Claiming...' : 'Redirecting...'}
                              </div>
                            ) : isTrialDone ? (
                              'Trial claimed'
                            ) : (
                              plan.buttonText
                            )}
                          </Button>
                          {plan.price > 0 && (
                            <p className="mt-2 text-center text-xs text-slate-500 dark:text-slate-400">
                              Opens Stripe Checkout; credits apply automatically on confirmation.
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </CardBody>
                </Card>
              </div>
            );
          })}
        </div>

        {/* Additional Info Section */}
        <div className="mt-14 text-center">
          <Typography className="mb-4 text-sm text-gray-600 dark:text-slate-400 sm:text-base">
            New customers receive 50 credits automatically at signup. The Trial adds 4 more credits when claimed, once per account. Paid packs are added automatically after payment.
          </Typography>
          <Typography className="text-sm text-gray-500 dark:text-slate-400">
            Questions about our plans? <a href="mailto:sales@asinex.com?subject=Plan%20inquiry" className="text-blue-600 hover:underline dark:text-blue-300">Contact our sales team</a>
          </Typography>
        </div>
      </div>
    </div>
  );
}

export default PaidPlans;
