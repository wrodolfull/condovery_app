import { useLocalSearchParams } from "expo-router";
import SellerPanel from "@/screens/SellerPanel";

/** Remount only on new notification or inline-edit targets, preserving manual tab changes. */
export default function SellerRoute() {
  const {tab,order_id,review_id,product_id,action}=useLocalSearchParams<{
    tab?:string;order_id?:string;review_id?:string;product_id?:string;action?:string
  }>();
  return <SellerPanel key={[tab??"",order_id??"",review_id??"",product_id??"",action??""].join(":")}/>;
}
