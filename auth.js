export function isEmailNotConfirmedError(error) {
  const code = String(error && error.code || "").toLowerCase();
  const message = String(error && error.message || "");
  return code === "email_not_confirmed" || /\bemail not confirmed\b/i.test(message);
}

export function formatConfirmationResendError(error) {
  const code = String(error && error.code || "").toLowerCase();
  const message = String(error && error.message || "").trim();
  const status = Number(error && error.status);
  if (status === 429 || /rate.?limit/i.test(`${code} ${message}`)) {
    return `Supabase is rate-limiting confirmation emails. Wait before trying again.${message ? ` ${message}` : ""}`;
  }
  return `Could not resend the confirmation email.${message ? ` ${message}` : " Please try again later."}`;
}

export function resendSignupConfirmation(client, email, emailRedirectTo) {
  return client.auth.resend({
    type: "signup",
    email,
    options: { emailRedirectTo }
  });
}
