"use client";

import React, { FC, ReactNode } from "react";

interface Props {
  title: string;
  children: ReactNode;
  // Kept for compatibility with existing pages; the TOSSI layout is full width.
  colSize?: number;
  sub?: ReactNode;
}

const PageHeader: FC<Props> = ({ title, children, sub }) => {
  return (
    <div className="t-pagehead">
      <div style={{ minWidth: 0 }}>
        {title && <h1 className="t-pagehead__title">{title}</h1>}
        {sub && <div className="t-pagehead__sub">{sub}</div>}
      </div>
      <div className="t-pagehead__actions t-pagehead__actions--vanilla">{children}</div>
    </div>
  );
};

export default PageHeader;
