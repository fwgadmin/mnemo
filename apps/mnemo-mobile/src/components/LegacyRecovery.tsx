import React, { useEffect, useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';
import * as device from '../data/deviceNotes';
import { legacyDrafts } from '../sync/legacyDrafts';
import { useAppTheme } from '../theme/theme';

export function LegacyRecovery() {
  const theme = useAppTheme();
  const [drafts, setDrafts] = useState<Awaited<ReturnType<typeof legacyDrafts>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    void legacyDrafts().then(setDrafts).catch(() => setError(true));
  }, []);
  if (error) return <Text style={{ color: theme.danger }}>Couldn’t read older changes. Keep this installation until you recover them.</Text>;
  if (!drafts || (!drafts.copies.length && !drafts.deletes)) return null;

  async function recover() {
    if (busy || !drafts) return;
    setBusy(true);
    try {
      for (const note of drafts.copies) await device.recover(note);
      Alert.alert('Copies saved', 'Choose On this device under Workspace to review the notes. Existing copies were left alone.');
    } catch {
      Alert.alert('Recovery interrupted', 'Your original changes are still here. Try again to recover the remaining notes.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ padding: 14, marginVertical: 12, backgroundColor: theme.surfaceActive, borderRadius: 12, gap: 8 }}>
      <Text style={{ color: theme.text, fontSize: 17, fontWeight: '600' }}>Older offline changes</Text>
      <Text style={{ color: theme.text }}>
        The previous app saved changes without a database address. They won’t upload automatically.
        {drafts.deletes > 0 ? ' Pending deletions were skipped. Review those notes in their original database.' : ''}
      </Text>
      {drafts.copies.length > 0 && (
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => void recover()}
          style={{ minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ color: theme.primary, fontWeight: '600' }}>
            {busy ? 'Saving…' : 'Save local copies (' + drafts.copies.length + ')'}
          </Text>
        </Pressable>
      )}
    </View>
  );
}
