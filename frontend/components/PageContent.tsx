"use client";

import React, { FC, ReactNode } from "react";

interface Props {
  children: ReactNode;
  // Kept for compatibility with existing pages; the TOSSI layout is full width.
  colSize?: number;
}

const PageContent: FC<Props> = ({ children }) => {
  return <div>{children}</div>;
};

export default PageContent;
