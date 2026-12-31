import { useCallback, useEffect, useRef, useState } from "react";
import type { AppData } from "../domain/model";
import { INITIAL_DATA } from "../domain/seed";
import { readPersistedData, writePersistedData } from "./persistence";

function freshSeed(): AppData {
  return JSON.parse(JSON.stringify(INITIAL_DATA)) as AppData;
}

export function useLojelData() {
  const [data, setData] = useState<AppData>(freshSeed);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const current = useRef(data);

  useEffect(() => {
    let alive = true;
    readPersistedData()
      .then(async (saved) => {
        const value = saved ?? freshSeed();
        if (!saved) await writePersistedData(value);
        if (alive) {
          current.current = value;
          setData(value);
          setReady(true);
        }
      })
      .catch(() => {
        if (alive) {
          setStorageError("本機資料庫初始化失敗；本次操作仍可試用，但尚未保存。請重新開啟或檢查原生建置。");
          setReady(true);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  const commit = useCallback((change: (previous: AppData) => AppData) => {
    const next = change(current.current);
    current.current = next;
    setData(next);
    writePersistedData(next).catch(() => setStorageError("本機資料保存失敗，請先匯出備份再繼續操作。"));
  }, []);

  const replaceData = useCallback((next: AppData) => {
    current.current = next;
    setData(next);
    writePersistedData(next).catch(() => setStorageError("匯入完成，但寫入本機資料庫失敗。"));
  }, []);

  return { data, ready, storageError, commit, replaceData };
}
