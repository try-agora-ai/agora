// The address the last sign-in link went to. The expired-link page fills it in, because the API sends the person
// back with only `?error=` and the link may be opened in another tab. It is forgotten once the person is signed in.
const KEY = "agora:sign-in-email";

export const rememberSignInEmail = (email: string) => window.localStorage.setItem(KEY, email);

export const readSignInEmail = () => window.localStorage.getItem(KEY);

export const forgetSignInEmail = () => window.localStorage.removeItem(KEY);
