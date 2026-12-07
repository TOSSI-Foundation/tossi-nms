"use client";

import React, { FC, ReactNode } from "react";
import { PageHead } from "./tossi/ui";

interface Props {
  title: string;
  children: ReactNode;
  // Kept for compatibility with existing pages; the TOSSI layout is full width.
  colSize?: number;
  sub?: ReactNode;
}

// The older pages' header (Users, empty pages): the same as PageHead, so its title goes to the app bar (H2).
const PageHeader: FC<Props> = ({ title, children, sub }) => <PageHead title={title} sub={sub} actions={children} />;

export default PageHeader;
