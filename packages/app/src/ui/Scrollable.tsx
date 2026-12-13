// What scrolls in the app: a ScrollView (web: Scrollable.web.tsx, with its own thumb over a lane
// at the right edge). On a phone the system's indicators are thin and over the content already.

import type { ComponentRef, ReactNode, Ref } from "react";
import { ScrollView, type ScrollViewProps } from "react-native";

export type ScrollableProps = Omit<ScrollViewProps, "horizontal"> & { ref?: Ref<ComponentRef<typeof ScrollView>>; children?: ReactNode };

export function Scrollable({ ref, ...props }: ScrollableProps) {
  return <ScrollView ref={ref} {...props} />;
}
