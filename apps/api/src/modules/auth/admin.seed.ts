import { hashPassword, parseCredentials } from './auth-credentials';
import { AuthProblem } from './auth-problem';
import { AuthStore } from './auth.store';

async function seedAdmin() {
  const { email, password } = parseCredentials({
    email: process.env.TICKETFLOW_ADMIN_EMAIL,
    password: process.env.TICKETFLOW_ADMIN_PASSWORD,
  }, true);

  const store = new AuthStore();
  try {
    const created = await store.provisionAdmin(email, await hashPassword(password));
    console.log(created ? 'Admin account created.' : 'Admin account already exists.');
  } finally {
    await store.onModuleDestroy();
  }
}

void seedAdmin().catch((error: unknown) => {
  console.error(error instanceof AuthProblem ? error.title : 'Admin provisioning failed.');
  process.exitCode = 1;
});
