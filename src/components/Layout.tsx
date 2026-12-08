"use client";

import React, { ReactNode } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import Link from "next/link";
import PackageJson from "../../package.json";

type Props = {
  children: ReactNode;
};
export function Layout({ children }: Props) {
  const session = useSession();
  const pathname = usePathname();
  const isAuthPage = pathname === "/login" || pathname === "/register";

  return (
    <div>
      <nav className="navbar navbar-expand-lg bg-body-tertiary mb-3 p-4 py-2">
        <div className="container-fluid gap-2 d-flex justify-content-between align-items-baseline">
          <div>
            <a className="navbar-brand" href="/">
              💪 Ты в зале
            </a>
            <a
              className="navbar-brand"
              href="https://github.com/Dezzpil/meingym/blob/main/CHANGELOG.md"
              target="_blank"
            >
              <span className="badge text-bg-primary">
                {PackageJson.version}
              </span>
            </a>
            {session.status === "authenticated" ? (
              <Link href={"/profile"}>{session.data?.user?.name}</Link>
            ) : (
              ""
            )}
          </div>

          <ul className="list-inline d-inline-flex flex-wrap column-gap-3 row-gap-1 mb-0">
            <li className="list-inline-item">
              <Link href={`/trainings`} className="">
                Тренировки
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/trainings/plan`} className="">
                План
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/records`} className="">
                Рекорды
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/actions`} className="">
                Упражнения
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/equipment`} className="">
                Оборудование
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/musclesgroups`} className="">
                Группы
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/muscles`} className="">
                Мышцы
              </Link>
            </li>
            <li className="list-inline-item">
              <Link href={`/mcp-tokens`} className="">
                MCP
              </Link>
            </li>
          </ul>
        </div>
      </nav>
      {session.status === "loading" && !isAuthPage && (
        <div className="p-4 py-2">
          <div className="spinner-border" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      )}
      <div className="p-4 py-2">
        {isAuthPage && children}
        {!isAuthPage && session.status === "authenticated" && children}
        {!isAuthPage && session.status === "unauthenticated" && (
          <p>
            Необходимо <Link href={"/login"}>войти в систему</Link> или{" "}
            <Link href={"/register"}>зарегистрироваться</Link>
          </p>
        )}
      </div>
    </div>
  );
}
