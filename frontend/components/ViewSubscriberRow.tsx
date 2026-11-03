import React, { FC, useState } from "react";
import { copyText } from "@/utils/copy";

interface Props {
  fieldName: string;
  fieldValue: string;
}

// one value of a subscriber: its name, the value in full (it wraps, never cut), and Copy beside it
const ViewSubscriberRow: FC<Props> = ({ fieldName, fieldValue }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="t-kvrow">
      <span className="t-kvrow__label">{fieldName}</span>
      <span className="t-kvrow__value t-mono">{fieldValue}</span>
      <button
        type="button"
        className="t-btn t-btn--sm"
        aria-label={`Copy ${fieldName}`}
        onClick={() => {
          setCopied(copyText(fieldValue));
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
};
export default ViewSubscriberRow;
