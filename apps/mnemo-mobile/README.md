# Mnemo Mobile

Mnemo for iPhone and Android opens directly into a device notebook. Tap **+** to start writing. Use the eye icon for Markdown preview and follow a [[Note title]] link, or use **Info** to set a category. The Notes filter looks at titles and snippets. Open the search icon under Categories to search full device notes.

## Where notes live

- Device notes live in a SQLite database in this installation. They work offline and never enter the Turso outbox. Uninstalling the app or clearing its data can delete them. Keep a separate copy of important text.
- To use a desktop vault, open **Settings**, enter the Turso database URL and token, then tap **Save & connect**. Leave **Workspace ID (advanced)** at `default` unless you want to enter a specific ID. Mobile edits Markdown notes only.
- Under **Notes** or **Categories**, tap **Workspace** and choose a synced workspace or **On this device**. The phone remembers your choice and keeps your connection. Switching does not copy notes or change the desktop selection.
- The list shows desktop profiles in this database and any older workspace IDs with notes. Use **Refresh** after desktop changes. Names sharing the same default notebook appear together. Desktop-only SQLite workspaces and profiles using a different database need separate access. Offline edits sync when you reopen their workspace online.
- In the connected notebook, recently opened notes are cached and edits can queue offline. Reconnect and refresh before changing servers or removing the app. Cached notes and pending changes stay with their database and workspace. If Settings shows **Older offline changes**, use **Save local copies** and review them in **On this device**. Older versions did not record a database address, so these edits never upload automatically.
- Credentials use SecureStore where available. Development builds without the native module may use fallback storage. Never commit credentials.

## Development

Use Node 22.22.2 or later in the Node 22 line. Run these commands from apps/mnemo-mobile.

```sh
npm ci
npm run typecheck
npx expo-doctor
npm run start
```

Run `npm run android` with Android Studio or `npm run ios` on a Mac with Xcode. Rebuild the client after native dependency changes. A compatible Expo Go installation can use `npx expo start --go`.

## Native previews

The **Native mobile previews** GitHub workflow produces an Android APK and an Apple silicon iPhone Simulator archive. Neither needs Metro. The Android preview has its own app ID and a temporary signing key. A new preview build may require uninstalling the previous preview, which removes its notes. Use test data. On a Mac, unzip the simulator archive and drag Mnemo.app onto a running iPhone Simulator.

## Signed builds

Use the global EAS CLI and sign in with access to the linked project. Run `eas build --platform android --profile preview` for a signed internal APK. Use `npm run eas:build:ios` and submit that specific build to TestFlight with `eas submit --platform ios --profile production --id BUILD_ID`. A simulator archive cannot be installed on an iPhone.

See [Mobile distribution](../../docs/MOBILE_DISTRIBUTION.md) for the project setup.
