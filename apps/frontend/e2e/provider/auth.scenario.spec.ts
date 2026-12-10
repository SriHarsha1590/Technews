import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} for the Firebase staging scenario`);
  return value;
}

test('live email signup, sign-in and delivered password reset on staging', async ({ page }) => {
  test.skip(process.env.TECHNEWS_AUTH_STAGING !== '1', 'Firebase project and test inbox are configured separately');
  const key = setting('TECHNEWS_AUTH_WEB_API_KEY');
  const authHost = setting('TECHNEWS_AUTH_ACTION_HOST');
  const inbox = new URL('/view/latest.txt', setting('TECHNEWS_AUTH_INBOX_URL'));
  if (inbox.protocol !== 'https:' && !(inbox.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(inbox.hostname))) {
    throw new Error('Use HTTPS or a local tunnel for the staging inbox');
  }
  const domain = setting('TECHNEWS_AUTH_INBOX_DOMAIN');
  const email = `technews-e2e-${randomUUID()}@${domain}`;
  const initialPassword = `Reader!${randomUUID()}`;
  const replacement = `Updated!${randomUUID()}`;
  const inboxAuthorization = process.env.TECHNEWS_AUTH_INBOX_AUTHORIZATION;
  const authRequest = (method: string, data: Record<string, string | boolean>) => fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:${method}?${new URLSearchParams({ key })}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(10_000) },
  );
  const signIn = (password: string) => authRequest('signInWithPassword', { email, password, returnSecureToken: true });
  async function deliveredCode(mode: 'verifyEmail' | 'resetPassword') {
    inbox.searchParams.set('query', `to:${email}`);
    let code: string | null = null;
    await expect.poll(async () => {
      const message = await fetch(inbox, {
        headers: inboxAuthorization ? { Authorization: inboxAuthorization } : {},
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (!message.ok) return false;
      const links = (await message.text()).match(/https:\/\/[^\s<>]+/g) ?? [];
      for (const link of links) {
        const url = URL.parse(link);
        if (url?.host === authHost && url.pathname === '/__/auth/action' && url.searchParams.get('mode') === mode) {
          code = url.searchParams.get('oobCode');
          if (code) return true;
        }
      }
      return false;
    }, { timeout: 45_000, message: `A Firebase ${mode} link should arrive in the staging inbox` }).toBe(true);
    if (!code) throw new Error('Firebase link has no action code');
    return code;
  }

  const policy = await fetch(`https://identitytoolkit.googleapis.com/v2/passwordPolicy?${new URLSearchParams({ key })}`, { signal: AbortSignal.timeout(10_000) });
  expect(policy.ok, 'Firebase password policy should be available').toBe(true);
  const requirements = await policy.json();
  expect(requirements).toMatchObject({
    enforcementState: 'ENFORCE',
    customStrengthOptions: { containsUppercaseCharacter: true, containsNonAlphanumericCharacter: true },
  });
  expect(requirements.customStrengthOptions.minPasswordLength).toBeGreaterThanOrEqual(8);

  // Only let the form create a user in the exact Firebase project configured for this check.
  await page.route('https://identitytoolkit.googleapis.com/v1/accounts:signUp?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('key') !== key) return route.abort();
    return route.continue();
  });

  let currentPassword = initialPassword;
  let registered = false;
  const expectInvalidCredentials = async () => {
    await page.goto('/signin');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill('Incorrect!Password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Incorrect email or password. Check your details and try again.');
  };
  try {
    await expectInvalidCredentials();
    const weakPassword = 'lowercaseonly';
    const weak = await authRequest('signUp', { email, password: weakPassword, returnSecureToken: true });
    if (weak.ok) {
      registered = true;
      currentPassword = weakPassword;
    }
    expect(weak.status, 'Firebase must reject weak signup passwords').toBe(400);
    expect((await weak.json()).error?.message).toMatch(/PASSWORD_DOES_NOT_MEET_REQUIREMENTS|WEAK_PASSWORD/);

    await page.goto('/signin?mode=signup');
    await page.getByLabel('Your name').fill('Staging Reader');
    await page.getByLabel('Email').fill(email);
    const password = page.getByLabel('Password', { exact: true });
    const createAccount = page.getByRole('button', { name: 'Create account' });
    await password.fill(weakPassword);
    await createAccount.click();
    await expect(page.getByRole('alert')).toContainText('uppercase letter');
    await password.fill(initialPassword);

    const result = page.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/accounts:signUp'));
    await createAccount.click();
    registered = (await result).ok();
    expect(registered, 'Firebase should enable Email/Password signup for this staging project').toBe(true);
    await expect(page.getByRole('heading', { name: 'Review the Terms of Use' })).toBeVisible();
    await page.getByRole('button', { name: 'Sign out and read as a guest' }).click();
    await page.waitForURL((url) => url.pathname === '/');
    await expectInvalidCredentials();
    expect((await signIn(initialPassword)).ok).toBe(true);
    const verified = await authRequest('update', { oobCode: await deliveredCode('verifyEmail') });
    expect(verified.ok, 'The delivered verification code should be valid').toBe(true);
    expect((await verified.json()).emailVerified).toBe(true);

    await page.goto('/signin?mode=reset');
    await page.getByLabel('Email').fill(email);
    await page.getByRole('button', { name: 'Send reset link' }).click();
    await expect(page.getByRole('status')).toHaveText('If an account exists for this email, we’ll send a reset link.');

    const reset = await authRequest('resetPassword', { oobCode: await deliveredCode('resetPassword'), newPassword: replacement });
    expect(reset.ok, 'The action code from the delivered reset link should be valid').toBe(true);
    currentPassword = replacement;
    const oldPassword = await signIn(initialPassword);
    expect(oldPassword.status).toBe(400);
    expect((await oldPassword.json()).error?.message).toMatch(/INVALID_PASSWORD|INVALID_LOGIN_CREDENTIALS/);

    await page.goto('/signin');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password', { exact: true }).fill(replacement);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Review the Terms of Use' })).toBeVisible();
  } finally {
    if (registered) {
      const session = await signIn(currentPassword);
      const idToken: string | undefined = (await session.json()).idToken;
      expect(Boolean(idToken), 'Sign in to remove the disposable Firebase account').toBe(true);
      const deleted = await authRequest('delete', { idToken: idToken! });
      expect(deleted.ok, 'Remove the disposable Firebase account').toBe(true);
    }
  }
});
