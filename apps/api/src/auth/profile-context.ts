import { AsyncLocalStorage } from 'node:async_hooks';

// Имя и язык профиля передаются из роута в хук afterAddMember (T006, FR-026):
// Better Auth не принимает их в createOrganization и addMember.
export type ProfileInput = { displayName: string; language: 'ru' | 'en' };

const storage = new AsyncLocalStorage<ProfileInput>();

export function runWithProfileInput<T>(input: ProfileInput, fn: () => Promise<T>): Promise<T> {
  return storage.run(input, fn);
}

export function getProfileInput(): ProfileInput | undefined {
  return storage.getStore();
}
