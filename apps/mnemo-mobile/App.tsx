import React from 'react';
import { StyleSheet, useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AppShell } from './src/AppShell';
import { ThemePreferenceProvider } from './src/context/ThemePreferenceContext';
import { getThemeForScheme } from './src/theme/theme';


/**
 * Sync imports only — lazy + Suspense was leaving a frame where iOS showed white before the stack painted.
 */
export default function App() {
  const scheme = useColorScheme();
  const bg = getThemeForScheme(scheme).background;
  return (
    <View style={[styles.root, { backgroundColor: bg }]}>
      <SafeAreaProvider>
        <ThemePreferenceProvider>
          <AppShell />
        </ThemePreferenceProvider>
      </SafeAreaProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
