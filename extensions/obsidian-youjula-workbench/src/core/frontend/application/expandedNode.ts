import { createContext, useContext } from "react";
export const ExpandedNodeContext = createContext<string | null>(null);
export const useExpandedNode = () => useContext(ExpandedNodeContext);
