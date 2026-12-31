# Android app

A small app (`android/`) that opens your own Temmo server and shows its notifications. The screens are the server's web page, so a Temmo update needs no app update. The [privacy policy](https://bcmyguest.github.io/temmo/android-privacy/) covers what the app stores and sends.

## Install and connect

1. Install the newest APK from the [Android releases](https://github.com/bcmyguest/temmo/releases?q=%22Temmo+for+Android%22&expanded=true) (tags `android-X.Y.Z`). Android asks once to allow installs from your browser.
2. Turn on Tailscale on the phone, or whatever makes the server reachable.
3. Open Temmo and type the server's https address, `TEMMO_UI_ORIGIN`. The app refuses `http`: the server takes actions from its https origin only.
4. Open **Settings**, **Notifications**, then **Turn on**, then **Send test**.

**Try the demo** opens a static copy of the web UI with sample data, hosted on GitHub Pages at `https://bcmyguest.github.io/temmo/demo/`. It is not saved as a server and has no push notifications; GitHub sees the request as any website host does, and nothing typed there is sent.

**Cannot reach <host>** offers **Try again** and **Change server**. At any other time, open **Settings**, **Account**, **Change server**, or long-press the app's icon and choose **Change server**. Changing the server ends the old one's subscription and sign-in.

## Notifications

The server sends the same encrypted Web Push as to a browser ([Phone UI](phone-ui.md#push-notifications)); the app decrypts it.

| Phone | Delivery |
|---|---|
| Google Play services | Google's push service, with no other app and no Firebase project |
| A [UnifiedPush](https://unifiedpush.org/users/distributors/) app such as ntfy | Through that app |
| Neither | **unsupported**: install a UnifiedPush app |

Android lists two channels: **Needs you** (approvals and questions) and **Messages**. A tap opens the item's thread. The notification has no Allow or Deny button.

## What it trusts and stores

- Only the server's origin loads in the app, plus GitHub's sign-in pages for the [optional sign-in](github-sign-in.md). Other web links open in the browser.
- The page reaches one app function, push on and off, through a channel open to the server's origin only.
- The phone stores the server address, the push subscription and the page's own cookies and storage. Android's backup leaves them out. The app sends nothing anywhere else.
- A certificate error is always refused.

## Build

CI (`.github/workflows/android.yml`) tests, lints and builds it, and keeps the debug APK for each pull request. Locally, with JDK 21, Gradle 9.9.4 and the Android 36 SDK:

```bash
gradle -p android testDebugUnitTest lintDebug assembleDebug
```

To release: raise `versionCode` and `versionName` in `android/app/build.gradle.kts`, merge, then run the **android** workflow on `main`. It signs with the key in the `android-release` environment. Keep a copy of that key: Android accepts updates only from the same key.

## Limits

- Android 8 or later.
- A passkey may not work inside the app; use a password and code for GitHub sign-in.
- The app has no download support.
