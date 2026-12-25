import { useCallback, useEffect, useRef, useState } from 'react';

export function Notice({ error, children }) {
  if (error) return <p className="notice error" role="alert">{error}</p>;
  return children ? <p className="notice" role="status">{children}</p> : null;
}

// Runs one action at a time and keeps its error message.
export function useAction() {
  const [state, setState] = useState({ busy: false, error: '' });
  const running = useRef(false);
  const run = useCallback(async (action) => {
    if (running.current) return;
    running.current = true;
    setState({ busy: true, error: '' });
    try {
      await action();
      setState({ busy: false, error: '' });
    } catch (err) {
      setState({ busy: false, error: err.message });
    } finally {
      running.current = false;
    }
  }, []);
  return { ...state, run };
}

export function useLoad(load) {
  const [state, setState] = useState({ data: null, error: '' });
  const latest = useRef(0);
  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const data = await load();
      if (turn === latest.current) setState({ data, error: '' });
    } catch (err) {
      if (turn === latest.current) setState((old) => ({ ...old, error: err.message }));
    }
  }, [load]);
  useEffect(() => { refresh(); }, [refresh]);
  return { ...state, refresh };
}
