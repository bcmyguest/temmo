# Android app privacy policy

Effective date: 2026-12-30

This policy covers the Temmo Android app, package `io.github.bcmyguest.temmo`. It does not cover the Temmo server you run yourself.

## The developer receives no data

The developer receives no data from the app. The app has no analytics, crash reporting or advertising library. It connects only to the server you enter, to GitHub's sign-in pages when your server uses GitHub sign-in, and to the push service for notifications.

## The server you enter

The app connects to the server address you type. It accepts only `https` addresses. It loads pages only from that server, plus GitHub's sign-in pages when your server uses GitHub sign-in. Other web links open in your browser. **Try the demo** loads a static page with sample data from GitHub Pages, `https://bcmyguest.github.io/temmo/demo/`; GitHub sees that request as any website host does, and nothing you type there is sent.

## What the phone stores

The app stores on the phone:

- the server address;
- the server's notification key and your push subscription (its endpoint and two keys);
- whether Android's notification prompt has been shown;
- the server page's cookies and storage, including any sign-in.

The app does not copy the files you attach and keeps no log of notifications. Android backup and phone-to-phone transfer leave this data out.

## Notifications

The server sends each notification encrypted, and the app decrypts it on the phone. Delivery depends on the phone:

- With Google Play services, the encrypted notification goes through Google's push service.
- With a UnifiedPush app, such as ntfy, it goes through that app.
- With neither, notifications are off until you install a UnifiedPush app.

The app shows each notification with Android's notification system. The app marks its notifications private, so Android can hide their content on a secure lock screen. Your phone's settings decide.

## Files you send

When a page asks for a file, Android's file picker opens. The file you choose goes to the server's page, which sends it to your server.

## Permissions

The app uses three permissions:

- **Internet**: to connect to your server and the push service.
- **Notifications**: to show notifications. The app asks when you turn notifications on.
- **Wake lock**: to keep the phone awake while a notification arrives. Android grants it without asking.

The app has no access to your location, contacts, camera, microphone or phone storage. It sees only the files you pick.

## Deleting data

- Uninstall the app. Android removes the data it stored.
- Or clear the app's data in Android's settings. You then type the server address again.
- Or long-press the app's icon and choose **Change server**. Entering a different address clears the page's cookies and storage, and it turns notifications off for the old server.

## Contact

Questions and requests: https://github.com/bcmyguest/temmo/issues
