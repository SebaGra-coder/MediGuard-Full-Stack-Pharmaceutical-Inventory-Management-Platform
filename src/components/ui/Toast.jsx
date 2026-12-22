'use client';

import { useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Icons } from "@/components/ui/Icons";

const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

const Toast = ({ message, type }) => {
  const mounted = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);

  if (!message || !mounted) return null;

  const bg = type === 'success' ? 'bg-emerald-600' : 'bg-rose-600';
  
  return createPortal(
    <div className={`fixed bottom-6 right-6 ${bg} text-white px-6 py-3 rounded-lg shadow-lg flex items-center gap-3 animate-in slide-in-from-bottom-5 z-[9999]`}>
      {type === 'success' ? <Icons.Check className="w-5 h-5"/> : <Icons.Shield className="w-5 h-5"/>}
      <span>{message}</span>
    </div>,
    document.body
  );
};

export default Toast;