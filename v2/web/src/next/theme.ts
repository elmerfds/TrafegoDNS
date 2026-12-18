/**
 * Light or dark for the new UI. Shares the saved preference with the current UI;
 * "system" follows the operating system until the person picks one.
 */
import { useEffect, useState } from 'react';
import { useThemeStore } from '../stores/themeStore';

const query = () => window.matchMedia('(prefers-color-scheme: dark)');

export function useMode(): { dark: boolean; setMode: (mode: 'light' | 'dark') => void } {
  const { theme, setTheme } = useThemeStore();
  const [systemDark, setSystemDark] = useState(() => query().matches);
  useEffect(() => {
    const mq = query();
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const dark = theme === 'dark' || (theme === 'system' && systemDark);
  return { dark, setMode: setTheme };
}
