import { useEffect, useRef, useState } from "react";
import { api, type TaStatus } from "./api";

/** Опрос /api/status панели: 2,5 с во время прогона, 5 с в простое. */
export function useTaStatus() {
  const [status, setStatus] = useState<TaStatus | null>(null);
  const [offline, setOffline] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      try {
        const s = await api.status();
        if (stopped) return;
        setStatus(s);
        setOffline(false);
        schedule(s.state === "running" ? 2500 : 5000);
      } catch {
        if (stopped) return;
        setStatus(null);
        setOffline(true);
        schedule(8000);
      }
    };
    const schedule = (ms: number) => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void tick(), ms);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  return { status, offline };
}
