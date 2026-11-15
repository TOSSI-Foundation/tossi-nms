import { Card, Empty, PageHead } from "@/components/tossi/ui";

// TOSSI RAN, Scenarios: empty for now
export default function Page() {
  return (
    <>
      <PageHead title="Scenarios" />
      <Card>
        <Empty icon="journal" title="Nothing here yet" />
      </Card>
    </>
  );
}
