import { withAppBase } from "@/utils/appEnv";

// Image URLs for the Services page sections (base-aware for /staging/ builds).
export const servicesImages = {
  structureBased: withAppBase("/img/structure-based-selection.jpg"),
  queryBased: withAppBase("/img/query-based-selection.jpeg"),
  propertyBased: withAppBase("/img/property-based-filtering.gif"),
  synthesisOnDemand: withAppBase("/img/synthesis-on-demand.jpeg"),
};
