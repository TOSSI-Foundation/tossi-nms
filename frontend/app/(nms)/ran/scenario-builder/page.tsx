import { Card, Empty, PageHead } from "@/components/tossi/ui";

// TOSSI RAN, Scenario builder: empty for now
export default function Page() {
  return (
    <>
      <PageHead title="Scenario builder" />
      <Card>
        <Empty icon="plus" title="Nothing here yet" />
      </Card>
    </>
  );
}
