import { a1Template } from "./RicA1";

describe("a1Template", () => {
  it("starts a new policy with every field, required ones first, each an empty value of its type", () => {
    const t = JSON.parse(a1Template({
      properties: { plmn: { type: "string" }, e2_node_id: { type: "string" }, amf_ue_ngap_id: { type: "integer" }, target_nr_cell_id: { type: ["string", "integer"] } },
      required: ["amf_ue_ngap_id", "target_nr_cell_id", "plmn"],
    }));
    expect(Object.keys(t)).toEqual(["amf_ue_ngap_id", "target_nr_cell_id", "plmn", "e2_node_id"]);
    expect(t).toEqual({ amf_ue_ngap_id: 0, target_nr_cell_id: "", plmn: "", e2_node_id: "" });
  });
  it("is an empty object for a type without a schema", () => {
    expect(a1Template({})).toBe("{}");
  });
});
