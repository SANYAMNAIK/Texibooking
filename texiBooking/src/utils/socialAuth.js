const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || "";
const APPLE_CLIENT_ID = import.meta.env.VITE_APPLE_CLIENT_ID || "";
const APPLE_REDIRECT_URI = import.meta.env.VITE_APPLE_REDIRECT_URI || window.location.origin;

export const googleSignInWithPopup = () => {
  return new Promise((resolve, reject) => {
    if (!GOOGLE_CLIENT_ID) {
      reject(new Error("Google OAuth is not configured"));
      return;
    }

    const googleAccounts = window.google?.accounts?.oauth2;
    if (!googleAccounts?.initCodeClient) {
      reject(new Error("Google script is not loaded"));
      return;
    }

    const client = googleAccounts.initCodeClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: "openid email profile",
      ux_mode: "popup",
      callback: (response) => {
        if (response?.error) {
          reject(new Error(response.error));
          return;
        }

        if (!response?.code) {
          reject(new Error("No Google authorization code received"));
          return;
        }

        resolve(response.code);
      },
    });

    client.requestCode();
  });
};

export const appleSignInWithPopup = async () => {
  if (!APPLE_CLIENT_ID) {
    throw new Error("Apple OAuth is not configured");
  }

  if (!window.AppleID?.auth) {
    throw new Error("Apple script is not loaded");
  }

  window.AppleID.auth.init({
    clientId: APPLE_CLIENT_ID,
    scope: "name email",
    redirectURI: APPLE_REDIRECT_URI,
    usePopup: true,
  });

  const response = await window.AppleID.auth.signIn();
  const idToken = response?.authorization?.id_token;

  if (!idToken) {
    throw new Error("No Apple identity token received");
  }

  const firstName = response?.user?.name?.firstName || "";
  const lastName = response?.user?.name?.lastName || "";
  const fullName = `${firstName} ${lastName}`.trim();

  return {
    idToken,
    fullName,
  };
};
