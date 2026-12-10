import { useCallback, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from './auth';
import { fetchReadIds, recordRead } from './api';

/** A story counts as read after the reader has spent this long on it. */
export const READ_AFTER_MS = 4000;

export function useReadTracking(accountReady: boolean) {
  const { user, token } = useAuth();
  const qc = useQueryClient();
  const sent = useRef(new Map<string, boolean>());
  const readIds = useQuery({
    queryKey: ['read-ids', user?.uid],
    queryFn: async () => new Set(await fetchReadIds(await token())),
    enabled: accountReady,
    staleTime: 60_000,
  });

  const { mutate } = useMutation({
    mutationFn: async ({ id, watched }: { id: string; watched: boolean }) => recordRead(await token(), id, watched),
    onSuccess: (_data, { id }) => {
      qc.setQueryData<Set<string>>(['read-ids', user?.uid], (previous) => new Set([...(previous ?? []), id]));
      void qc.invalidateQueries({ queryKey: ['read-ids', user?.uid] });
      void qc.invalidateQueries({ queryKey: ['history'] });
      void qc.invalidateQueries({ queryKey: ['stats'] });
    },
    onError: (_error, { id, watched }) => {
      if (sent.current.get(id) === watched) sent.current.delete(id);
    },
  });

  const markRead = useCallback((id: string, watched = false) => {
    if (!accountReady) return;
    const recorded = sent.current.get(id);
    if (recorded === true || (recorded === false && !watched)) return;
    sent.current.set(id, watched);
    mutate({ id, watched });
  }, [accountReady, mutate]);

  return { readIds: readIds.data, markRead: accountReady ? markRead : undefined };
}
