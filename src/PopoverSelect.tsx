import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import './popover-select.css';

export type PopoverOption = { value: string; label: string };

export default function PopoverSelect({ value, options, placeholder, heading, ariaLabel, placement = 'bottom', menuWidth, disabled = false, className = '', trigger, actionMenu = false, onChange }: {
  value: string; options: PopoverOption[]; placeholder?: string; heading?: string; ariaLabel: string; placement?: 'top' | 'bottom'; menuWidth?: number; disabled?: boolean; className?: string; trigger?: ReactNode; actionMenu?: boolean; onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = options.find(option => option.value === value);
  const positionMenu = useCallback(() => {
    const anchor = rootRef.current?.getBoundingClientRect();
    if (!anchor) return;
    const width = Math.min(menuWidth ?? Math.max(anchor.width, 220), window.innerWidth - 16);
    const estimatedHeight = Math.min(300, 12 + options.length * 30 + (heading ? 25 : 0));
    const spaceAbove = anchor.top - 8;
    const spaceBelow = window.innerHeight - anchor.bottom - 8;
    let above = placement === 'top';
    if (above && spaceAbove < Math.min(estimatedHeight, 120) && spaceBelow > spaceAbove) above = false;
    if (!above && spaceBelow < Math.min(estimatedHeight, 120) && spaceAbove > spaceBelow) above = true;
    const height = Math.min(estimatedHeight, Math.max(80, above ? spaceAbove : spaceBelow));
    setMenuStyle({ top: above ? anchor.top - height - 7 : anchor.bottom + 7, left: Math.min(Math.max(8, anchor.left), window.innerWidth - width - 8), width, maxHeight: height, visibility: 'visible' });
  }, [heading, menuWidth, options.length, placement]);
  useLayoutEffect(() => {
    if (!open) return;
    positionMenu();
    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);
    return () => { window.removeEventListener('resize', positionMenu); window.removeEventListener('scroll', positionMenu, true); };
  }, [open, positionMenu]);
  useEffect(() => {
    if (!open) return;
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]') ?? [])];
    const selectedIndex = options.findIndex(option => option.value === value);
    items[selectedIndex >= 0 ? selectedIndex : 0]?.focus();
  }, [open, options, value]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (event.target instanceof Node && !rootRef.current?.contains(event.target) && !menuRef.current?.contains(event.target)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); setOpen(false); rootRef.current?.querySelector<HTMLButtonElement>('.popover-select-trigger')?.focus(); } };
    window.addEventListener('mousedown', outside); window.addEventListener('keydown', escape);
    return () => { window.removeEventListener('mousedown', outside); window.removeEventListener('keydown', escape); };
  }, [open]);
  const button = trigger ?? <><span>{selected?.label ?? placeholder}</span><ChevronDown size={14} /></>;
  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]') ?? [])];
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    if (!items.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); items[(current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
    if (event.key === 'Home') { event.preventDefault(); items[0]?.focus(); }
    if (event.key === 'End') { event.preventDefault(); items[items.length - 1]?.focus(); }
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); rootRef.current?.querySelector<HTMLButtonElement>('.popover-select-trigger')?.focus(); }
  };
  return <div className={`popover-select ${actionMenu ? 'popover-action-menu' : ''} ${className}`} ref={rootRef}>
    <button className="popover-select-trigger" type="button" aria-label={ariaLabel} title={ariaLabel} aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(current => !current)}>{button}</button>
    {open && createPortal(<div className="popover-select-menu" ref={menuRef} role="menu" style={menuStyle} onKeyDown={moveFocus}>{heading && <div className="popover-select-heading">{heading}</div>}{options.map(option => <button className={option.value === value ? 'selected' : ''} type="button" role={actionMenu ? 'menuitem' : 'menuitemradio'} {...(!actionMenu && { 'aria-checked': option.value === value })} key={option.value} onClick={() => { onChange(option.value); setOpen(false); }}><span>{option.label}</span>{!actionMenu && option.value === value && <Check size={15} />}</button>)}</div>, rootRef.current?.closest('dialog') ?? document.body)}
  </div>;
}
