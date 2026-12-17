import type { Metadata } from "next";
import Kickoff from "../../components/Kickoff";

export const metadata: Metadata = {
  title: "Panna Futures — keeper positioning replay",
  description:
    "Historical replay of Arsenal v Fulham, Highbury 2003. Paired keeper-positioning scenarios over StatsBomb open data.",
};

export default function Page() {
  return <Kickoff mode="futures" />;
}
