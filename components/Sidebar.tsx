'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard, CalendarRange, Users, PieChart, BadgeDollarSign,
  HandCoins, FileText, Coins, ScrollText, KeyRound,
} from 'lucide-react';

const items = [
  { href: '/admin/dashboard',      label: 'Dashboard',      icon: LayoutDashboard },
  { href: '/admin/monthly-profit', label: 'Monthly Profit', icon: CalendarRange },
  { href: '/admin/shareholders',   label: 'Shareholders',   icon: Users },
  { href: '/admin/portfolios',     label: 'Portfolios',     icon: PieChart },
  { href: '/admin/distributions',  label: 'Distributions',  icon: BadgeDollarSign },
  { href: '/admin/payouts',        label: 'Payouts',        icon: HandCoins },
  { href: '/admin/reports',        label: 'Reports',        icon: FileText },
  { href: '/admin/audit-logs',     label: 'Audit Logs',     icon: ScrollText },
];

// Admins only: this page confirms months and marks money as forwarded.
const adminItems = [
  { href: '/admin/profit',         label: 'Profit',         icon: Coins },
];

// Owner-only: setting another person's password is impersonation-capable.
const superAdminItems = [
  { href: '/admin/users',          label: 'Users',          icon: KeyRound },
];

/**
 * Nav contents only — the shell decides whether this sits in a fixed rail
 * (desktop) or a slide-in drawer (mobile). `onNavigate` lets the shell close
 * the drawer when a link is tapped.
 */
export default function Sidebar({
  role,
  onNavigate,
}: {
  role?: string;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const isAdmin = role === 'super_admin' || role === 'admin';
  const nav = [items[0], ...(isAdmin ? adminItems : []), ...items.slice(1), ...(role === 'super_admin' ? superAdminItems : [])];

  return (
    <div className="h-full flex flex-col" style={{ background: '#0c0b09' }}>
      {/* Logo */}
      <div className="px-5 py-5 border-b shrink-0" style={{ borderColor: 'rgba(201,162,39,0.15)' }}>
        <div className="flex items-center gap-3">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center font-bold text-sm shrink-0"
            style={{ background: 'linear-gradient(135deg, #c9a227, #e8c96a)', color: '#0c0b09' }}
          >
            RA
          </div>
          <div>
            <div className="text-white font-bold text-sm leading-tight">RASHED ALI</div>
            <div className="text-[10px] tracking-widest font-medium" style={{ color: '#c9a227' }}>
              MANAGEMENT
            </div>
          </div>
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-0.5">
        <p className="px-3 mb-3 text-[10px] font-bold uppercase tracking-widest" style={{ color: 'rgba(201,162,39,0.5)' }}>
          Navigation
        </p>
        {nav.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              aria-current={active ? 'page' : undefined}
              className={`group flex items-center gap-3 px-3 py-3 lg:py-2.5 rounded-xl text-sm font-medium transition-all duration-150 ${
                active
                  ? 'bg-[rgba(201,162,39,0.14)] text-[#c9a227]'
                  : 'text-white/55 hover:bg-[rgba(201,162,39,0.1)] hover:text-[#c9a227]'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {label}
            </Link>
          );
        })}
      </nav>

      {/* Footer */}
      <div className="px-5 py-4 border-t shrink-0" style={{ borderColor: 'rgba(201,162,39,0.1)' }}>
        <p className="text-[11px]" style={{ color: 'rgba(255,255,255,0.25)' }}>
          © {new Date().getFullYear()} Rashed Ali Co.
        </p>
      </div>
    </div>
  );
}
