"use client";

import { FC, ReactNode } from "react";
import { usePathname } from "next/navigation";
import PageHeader from "@/components/PageHeader";
import { Card, Empty } from "@/components/tossi/ui";
import type { IconName } from "@/components/tossi/Icon";

interface Props {
  title: string;
  pageTitle?: string;
  icon?: IconName;
  image?: string;
  message?: ReactNode;
  onClick: () => void;
  buttonText: string;
}

const PAGES: Record<string, [string, IconName]> = {
  "/core/subscribers": ["Subscribers", "subscribers"],
  "/core/inventory": ["gNB inventory", "inventory"],
  "/system/users": ["Users", "users"],
};

const EmptyStatePage: FC<Props> = ({ title, pageTitle, icon, message = "", onClick, buttonText }) => {
  const page = PAGES[usePathname()];
  pageTitle = pageTitle ?? page?.[0] ?? "";
  icon = icon ?? page?.[1] ?? "info";
  return (
    <>
      <PageHeader title={pageTitle}>{null}</PageHeader>
      <Card>
        <Empty
          icon={icon}
          title={title}
          action={
            <button className="t-btn t-btn--primary" onClick={onClick}>
              {buttonText}
            </button>
          }
        >
          {message}
        </Empty>
      </Card>
    </>
  );
};

export default EmptyStatePage;
