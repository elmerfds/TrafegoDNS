/** Short notices shown bottom right: useToast.getState().push('Saved') or the hook. */
import { create } from 'zustand';

interface ToastState { items: Array<{ id: number; text: string; bad?: boolean }>; push: (text: string, bad?: boolean) => void; drop: (id: number) => void }
let seq = 0;
export const useToast = create<ToastState>((set) => ({
  items: [],
  push: (text, bad) => {
    const id = ++seq;
    set((s) => ({ items: [...s.items, { id, text, bad }] }));
    setTimeout(() => set((s) => ({ items: s.items.filter((i) => i.id !== id) })), 4000);
  },
  drop: (id) => set((s) => ({ items: s.items.filter((i) => i.id !== id) })),
}));
