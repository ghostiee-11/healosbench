"use client";
import Link from "next/link";
import { ModeToggle } from "./mode-toggle";

export default function Header() {
  const links = [
    { to: "/", label: "Runs" },
    { to: "/runs/new", label: "New run" },
    { to: "/compare", label: "Compare" },
  ] as const;

  return (
    <div>
      <div className="flex flex-row items-center justify-between px-4 py-2">
        <nav className="flex items-center gap-6 text-sm">
          <span className="font-mono font-bold tracking-wider">HEALOSBENCH</span>
          {links.map(({ to, label }) => (
            <Link key={to} href={to} className="hover:underline">
              {label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <ModeToggle />
        </div>
      </div>
      <hr />
    </div>
  );
}
