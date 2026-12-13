import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useConnection } from '../context/ConnectionContext';
import { useMainTab } from '../navigation/MainTabContext';
import { useAppTheme } from '../theme/theme';

export function WorkspacePicker() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const { setMainTab } = useMainTab();
  const { configured, hasConnection, tenantId, workspaces, workspaceStatus, refreshWorkspaces,
    switchWorkspace, isOnline } = useConnection();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const current = configured ? tenantId : null;
  const active = configured ? workspaces.find(w => w.id === tenantId)?.name ?? tenantId : 'On this device';

  const close = () => setOpen(false);
  const choose = async (id: string | null) => {
    if (busy) return;
    if (id === current) return close();
    setBusy(true);
    try {
      await switchWorkspace(id);
      close();
    } finally {
      setBusy(false);
    }
  };

  function row(id: string | null, name: string) {
    const selected = current === id;
    return (
      <Pressable
        key={id === null ? 'local' : 'remote-' + id}
        accessibilityRole="button"
        accessibilityState={{ selected }}
        disabled={busy}
        onPress={() => void choose(id)}
        style={({ pressed }) => [styles.row, {
          backgroundColor: selected || pressed ? theme.surfaceActive : theme.surface,
        }]}>
        <Ionicons name={id === null ? 'phone-portrait-outline' : 'cloud-outline'} size={21} color={theme.textMuted} />
        <View style={{ flex: 1 }}>
          <Text style={[styles.name, { color: theme.text }]}>{name}</Text>
          {id !== name && (
            <Text style={{ color: theme.textMuted, fontSize: 13 }}>{id ?? 'Local notes only'}</Text>
          )}
        </View>
        {selected && <Ionicons name="checkmark" size={23} color={theme.primary} />}
      </Pressable>
    );
  }

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={'Switch workspace, ' + active}
        accessibilityState={{ expanded: open }}
        onPress={() => { setOpen(true); refreshWorkspaces(); }}
        style={styles.trigger}>
        <View style={[styles.pill, { backgroundColor: theme.chipBg }]}>
          <Ionicons name="layers-outline" size={17} color={theme.text} />
          <Text numberOfLines={1} style={{ flexShrink: 1, color: theme.text, fontWeight: '600' }}>
            Workspace · {active}
          </Text>
          <Ionicons name="chevron-down" size={16} color={theme.text} />
        </View>
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <View style={styles.overlay}>
          <Pressable style={StyleSheet.absoluteFill} onPress={close} accessible={false} />
          <View accessibilityViewIsModal style={[styles.sheet, {
            backgroundColor: theme.surface, paddingBottom: Math.max(insets.bottom, 12),
          }]}>
            <View style={styles.heading}>
              <Text style={{ color: theme.text, fontSize: 21, fontWeight: '700', flex: 1 }}>Switch workspace</Text>
              {workspaceStatus === 'loading' && <ActivityIndicator color={theme.primary} />}
              <Pressable accessibilityLabel="Close" accessibilityRole="button" onPress={close} style={styles.close}>
                <Ionicons name="close" size={25} color={theme.textMuted} />
              </Pressable>
            </View>
            <ScrollView style={{ flexShrink: 1 }}>
              {row(null, 'On this device')}
              {hasConnection && (
                <View style={styles.heading}>
                  <Text style={{ color: theme.textMuted, flex: 1, fontWeight: '600' }}>Synced workspaces</Text>
                  {isOnline && (
                    <Pressable accessibilityRole="button" onPress={refreshWorkspaces} style={styles.action}>
                      <Text style={{ color: theme.primary }}>Refresh</Text>
                    </Pressable>
                  )}
                </View>
              )}
              {hasConnection && (!isOnline || workspaceStatus === 'error') && (
                <Text style={[styles.help, { color: theme.textMuted }]}>
                  {isOnline ? 'Couldn’t refresh workspaces. Check your connection and try again.'
                    : 'Offline. Connect to refresh this list.'}
                </Text>
              )}
              {workspaces.map(w => row(w.id, w.name))}
              <Text style={[styles.help, { color: theme.textMuted }]}>
                {hasConnection ? 'Switching keeps notes in their original workspace. Only workspaces in the connected database appear here.'
                  : 'Connect your desktop Turso database to see your synced workspaces here.'}
              </Text>
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                style={styles.action}
                onPress={() => { close(); setMainTab('settings'); }}>
                <Text style={[styles.name, { color: theme.primary }]}>
                  {hasConnection ? 'Connection settings' : 'Connect in Settings'}
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  trigger: { alignSelf: 'flex-start', maxWidth: '100%', minHeight: 44, justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 18, paddingHorizontal: 12, paddingVertical: 8 },
  overlay: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.38)' },
  sheet: { alignSelf: 'center', width: '100%', maxWidth: 560, maxHeight: '86%', padding: 12,
    borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  heading: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingLeft: 12, gap: 8 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 12, borderRadius: 12 },
  name: { fontSize: 16, fontWeight: '600' },
  help: { marginHorizontal: 12, marginVertical: 10, fontSize: 14, lineHeight: 20 },
  action: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center' },
});
