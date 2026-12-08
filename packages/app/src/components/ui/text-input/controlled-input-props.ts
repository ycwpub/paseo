import type { StyleProp, TextStyle } from "react-native";

export interface ControlledEditingTextInputProps {
  /**
   * Optional controlled value. The platform implementations synchronize it
   * imperatively so IME composition is not interrupted by React rerenders.
   */
  value?: string;
  textInputStyle?: StyleProp<TextStyle>;
}

declare module "./types" {
  interface EditingTextInputProps extends ControlledEditingTextInputProps {}
}
