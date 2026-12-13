/* oxlint-disable no-restricted-imports, paseo/no-raw-pressable -- Test-only adapters exercise the owned screen without booting shared theme and native editing providers. */
import { vi } from "vitest";
import { Pressable, TextInput } from "react-native";
vi.mock("../components/ui/press-highlight", () => ({ PressHighlight: Pressable }));
vi.mock("../components/ui/form-field", () => ({ FormTextInput: TextInput }));
