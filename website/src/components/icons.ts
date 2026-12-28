import { createElement } from "react";
import {
  ApiOutlined,
  BranchesOutlined,
  CloudServerOutlined,
  FilterOutlined,
  LineChartOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from "@ant-design/icons";

/** Named import map keeps the icon bundle tree-shakeable (no dynamic lookup). */
const ICONS = {
  ApiOutlined,
  BranchesOutlined,
  CloudServerOutlined,
  FilterOutlined,
  LineChartOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
};

export function iconFor(name: string): React.ReactNode {
  const Cmp = ICONS[name as keyof typeof ICONS];
  return Cmp === undefined ? null : createElement(Cmp);
}
