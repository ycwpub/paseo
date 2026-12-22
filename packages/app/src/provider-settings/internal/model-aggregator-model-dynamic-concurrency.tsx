/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- 模型动态并发度草稿行绑定当前模型索引与字段更新。 */
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS } from "@getpaseo/protocol/model-aggregator";
import type { AggregatorTargetModelDraft } from "./model-aggregator-form";
import { TextField } from "./model-aggregator-controls";
import type { useAggregatorStyles } from "./model-aggregator-host";

type AggregatorStyles = ReturnType<typeof useAggregatorStyles>;

export function ModelDynamicConcurrencyFields({
  model,
  modelIndex,
  styles,
  patch,
}: {
  model: AggregatorTargetModelDraft;
  modelIndex: number;
  styles: AggregatorStyles;
  patch: (value: Partial<AggregatorTargetModelDraft>) => void;
}) {
  const updateTier = (index: number, field: "usageRatePercent" | "concurrency", value: string) => {
    patch({
      dynamicTiers: model.dynamicTiers.map((tier, tierIndex) =>
        tierIndex === index ? { ...tier, [field]: value } : tier,
      ),
    });
  };
  const addTier = () => {
    if (model.dynamicTiers.length >= MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS) return;
    patch({ dynamicTiers: [...model.dynamicTiers, { usageRatePercent: "", concurrency: "" }] });
  };
  const removeTier = (index: number) => {
    patch({ dynamicTiers: model.dynamicTiers.filter((_tier, tierIndex) => tierIndex !== index) });
  };
  return (
    <>
      <View style={styles.spacer} />
      <View style={styles.row}>
        <Text style={styles.label}>启用动态并发度</Text>
        <Switch
          value={model.dynamicConcurrencyEnabled}
          onValueChange={(value) => patch({ dynamicConcurrencyEnabled: value })}
          testID={`agg-model-${modelIndex}-dynamic-toggle`}
        />
      </View>
      <Text style={styles.hint}>
        根据该模型 token
        使用率分档设置并发令牌：按统计窗口内的使用率分位周期更新档位；使用率突增到更高档位时立即降档，只降不升。静态任务并发度作为动态并发度上限。
      </Text>
      {model.dynamicConcurrencyEnabled ? (
        <>
          <View style={styles.row}>
            <View style={styles.flex1}>
              <TextField
                label="动态更新间隔（分钟）"
                value={model.dynamicUpdateIntervalMinutes}
                onChangeText={(value) =>
                  patch({ dynamicUpdateIntervalMinutes: value.replace(/[^0-9]/g, "") })
                }
                keyboardType="numeric"
                testID={`agg-model-${modelIndex}-dynamic-interval`}
              />
            </View>
            <View style={styles.flex1}>
              <TextField
                label="动态统计窗口（分钟）"
                value={model.dynamicWindowMinutes}
                onChangeText={(value) =>
                  patch({ dynamicWindowMinutes: value.replace(/[^0-9]/g, "") })
                }
                keyboardType="numeric"
                testID={`agg-model-${modelIndex}-dynamic-window`}
              />
            </View>
            <View style={styles.flex1}>
              <TextField
                label="使用率分位（如 90 表示 P90）"
                value={model.dynamicPercentile}
                onChangeText={(value) =>
                  patch({ dynamicPercentile: value.replace(/[^0-9.]/g, "") })
                }
                keyboardType="numeric"
                testID={`agg-model-${modelIndex}-dynamic-percentile`}
              />
            </View>
          </View>
          <Text style={styles.label}>并发档位（使用率上限% → 并发令牌）</Text>
          {model.dynamicTiers.map((tier, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- 档位草稿在编辑期间可能同时为空值。
            <View key={`model-${modelIndex}-dynamic-tier-${index}`} style={styles.row}>
              <View style={styles.flex1}>
                <TextField
                  label="使用率上限（%）"
                  value={tier.usageRatePercent}
                  onChangeText={(value) =>
                    updateTier(index, "usageRatePercent", value.replace(/[^0-9.]/g, ""))
                  }
                  keyboardType="numeric"
                  testID={`agg-model-${modelIndex}-dynamic-tier-rate-${index}`}
                />
              </View>
              <View style={styles.flex1}>
                <TextField
                  label="并发令牌"
                  value={tier.concurrency}
                  onChangeText={(value) =>
                    updateTier(index, "concurrency", value.replace(/[^0-9]/g, ""))
                  }
                  keyboardType="numeric"
                  testID={`agg-model-${modelIndex}-dynamic-tier-concurrency-${index}`}
                />
              </View>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => removeTier(index)}
                testID={`agg-model-${modelIndex}-dynamic-remove-tier-${index}`}
              >
                删除
              </Button>
            </View>
          ))}
          {model.dynamicTiers.length < MODEL_AGGREGATOR_MAX_DYNAMIC_CONCURRENCY_TIERS ? (
            <View style={styles.row}>
              <Button
                size="sm"
                variant="outline"
                onPress={addTier}
                testID={`agg-model-${modelIndex}-dynamic-add-tier`}
              >
                新增档位
              </Button>
            </View>
          ) : null}
        </>
      ) : null}
    </>
  );
}
