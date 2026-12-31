"use client";

import React, { forwardRef, useId } from 'react';
import type { LucideIcon, LucideProps } from 'lucide-react';
import data from './sidebar-icons.json';

type IconData = { base: string[]; accent: string[] };

const IconWrapper = forwardRef<SVGSVGElement, LucideProps & { name: string }>(
  ({ name, size = 24, strokeWidth: _strokeWidth, absoluteStrokeWidth: _absoluteStrokeWidth, color, className, children: _children, ...props }, ref) => {
    const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const iconId = `mind-grad-${id}`;
    const icon = (data as Record<string, IconData>)[name];

    if (!icon) return null;

    return (
      <svg
        ref={ref}
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        {...props}
        aria-hidden={props["aria-label"] ? undefined : true}
        data-sidebar-icon={name}
        className={['sidebar-icon', className].filter(Boolean).join(' ')}
        color={color}
      >
        <defs>
          <linearGradient id={iconId} gradientUnits="userSpaceOnUse" x1="2" y1="2" x2="22" y2="22">
            <stop offset="0%" stopColor="#a78bfa" />
            <stop offset="100%" stopColor="#22d3ee" />
          </linearGradient>
        </defs>
        {icon.base.map((d, i) => (
          <path key={`b-${i}`} d={d} />
        ))}
        {icon.accent.map((d, i) => (
          <path
            key={`a-${i}`}
            d={d}
            stroke={`url(#${iconId})`}
            className="sidebar-icon-accent"
            style={{ '--sidebar-icon-accent': 'url(#' + iconId + ')' } as React.CSSProperties}
            data-sidebar-accent=""
          />
        ))}
      </svg>
    );
  }
);

IconWrapper.displayName = 'IconWrapper';

export type SidebarIconName =
  | 'new-chat' | 'temporary-chat' | 'dashboard' | 'build' | 'trading'
  | 'code' | 'research' | 'projects' | 'files' | 'connected' | 'scheduled'
  | 'explore' | 'research-web' | 'frontier' | 'social' | 'gpt-wrapper'
  | 'intelligence' | 'agents' | 'tools' | 'skills' | 'voice' | 'runs'
  | 'memory' | 'activity' | 'help' | 'command' | 'speak' | 'controls'
  | 'pinned' | 'chat' | 'settings';

export const SidebarIcons = Object.keys(data).reduce((acc, key) => {
  const Icon = forwardRef<SVGSVGElement, LucideProps>((props, ref) => (
    <IconWrapper {...props} ref={ref} name={key} />
  ));
  Icon.displayName = `SidebarIcon.${key}`;
  acc[key as SidebarIconName] = Icon as LucideIcon;
  return acc;
}, {} as Record<SidebarIconName, React.ForwardRefExoticComponent<Omit<LucideProps, 'ref'> & React.RefAttributes<SVGSVGElement>>>);
