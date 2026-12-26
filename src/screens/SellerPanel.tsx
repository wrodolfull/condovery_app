import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, Pressable, ScrollView, Switch, View } from "react-native";
import { randomUUID } from "expo-crypto";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { Eye, Share2 } from "lucide-react-native";
import { useAuth } from "../auth";
import { useMarket } from "../market";
import { useResource } from "../hooks";
import { Button, Card, Empty, ErrorBox, Field, Picture, Screen, T } from "../ui";
import { SkeletonInsights, SkeletonOrderList, SkeletonSellerPanel } from "../components/LoadingSkeletons";
import { ShopShareSheet } from "../components/ShopShareSheet";
import { money, colors } from "../theme";
import { uploadPicture } from "../upload";
import { allowedPaymentMethods, PAYMENT_LABELS, type PaymentMethod } from "../domain/payment-methods";
import type { Product, Category, Order } from "../types";
import {optionGroupsSchema, selectionBounds, type OptionGroup} from "../domain/orders";
import { sellerItemDetails, sellerOrderDetails } from "../domain/seller-orders";
import { formatBRLInput, parseBRLInput } from "../domain/money-input";
import {sellerDraftScope,parseSellerDraft,type ShopDraft} from "../domain/shop-draft";
import {isCommercialProductCategory} from "../domain/category-purpose";
import {loadSellerDraft,removeSellerDraft,saveSellerDraft} from "../storage";
import { mergeLatestOrders, orderHistoryPath, type OrdersPage } from "../domain/order-pagination";
import {sellerOrderSections,sellerOrderCounts,sellerOrdersInSection,sellerOrderSection,type SellerOrderSection} from "../domain/seller-order-sections";
import {DailySalesChart} from "../components/DailySalesChart";
import type {DailySale} from "../domain/seller-insights";

type Shop = {
  id:string; slug:string; name:string; status:string; description:string; whatsapp:string;
  logo_image:string|null; cover_image:string|null; is_open:boolean; is_public?:boolean;
  delivery_enabled:boolean; pickup_enabled:boolean; delivery_fee_cents:number;
  lead_time:string; pickup_instructions:string; payment_methods:PaymentMethod[];
};
type ShopForm=ShopDraft;
const defaultShop:ShopForm = {
  name:"",description:"",whatsapp:"",logo_image:"",cover_image:"",is_open:true,is_public:false,
  delivery_enabled:true,pickup_enabled:true,delivery_fee_cents:"0",
  lead_time:"",pickup_instructions:"",payment_methods:["pix","credit_card","debit_card","cash"],
};
function fromShop(s:Shop):ShopForm {
  return {name:s.name,description:s.description,whatsapp:s.whatsapp,
    logo_image:s.logo_image??"",cover_image:s.cover_image??"",is_open:s.is_open,is_public:Boolean(s.is_public),
    delivery_enabled:s.delivery_enabled,pickup_enabled:s.pickup_enabled,
    delivery_fee_cents:((s.delivery_fee_cents??0)/100).toFixed(2).replace(".",","),lead_time:s.lead_time??"",
    pickup_instructions:s.pickup_instructions??"",
    payment_methods:allowedPaymentMethods(s.payment_methods)};
}
type Review={id:string;order_code:number;rating:number;description:string;status:string};
type Fair={id:string;title:string;starts_at:string;ends_at:string};
type FairApplication={fair_id:string;product_id:string;status:string};
type Insight={
  days:number;
  summary:{orders_total:number;awaiting:number;confirmed:number;completed:number;cancelled:number;
    completed_cents:string|number;average_cents:string|number};
  topProducts:{product_id:string;name:string;units:number}[];
  daily:DailySale[];
};
const tabs=["Pedidos","Produtos","Avaliações","Minha loja","Resultados","Feiras"] as const;
type Tab=typeof tabs[number];
const line={backgroundColor:"#FFFCF8",borderColor:"#E9E4DB",borderWidth:1,borderRadius:14,padding:14,gap:9} as const;

function SellerReviewRows({reviews,busy,onModerate,focusReviewId}:{reviews:Review[];busy:boolean;onModerate:(id:string,status:"approved"|"rejected")=>void;focusReviewId?:string}) {
  if(!reviews.length)return <Empty title="Sem avaliações" body="As avaliações dos compradores aparecerão aqui."/>;
  const sorted=focusReviewId?[...reviews].sort((a,b)=>a.id===focusReviewId?-1:b.id===focusReviewId?1:0):reviews;
  return <>{sorted.map(review=><View key={review.id} style={review.id===focusReviewId?{...line,borderColor:colors.orange,borderWidth:2}:line}>
    <T bold>Pedido #{review.order_code} · {review.rating}/5 estrelas</T>
    <T>{review.description}</T>
    <T>{review.status==="pending"?"Aguardando moderação":review.status==="approved"?"Aprovada":"Recusada"}</T>
    {review.status==="pending"&&(["approved","rejected"] as const).map(status=>
      <Button key={status} title={status==="approved"?"Aprovar avaliação":"Rejeitar avaliação"} secondary busy={busy}
        onPress={()=>onModerate(review.id,status)}/>)}
  </View>)}</>;
}

export default function SellerPanel() {
  const {api,viewer}=useAuth();
  const {tab:requestedTab,order_id:focusedOrderId,review_id:focusedReviewId,product_id:requestedProductId,action:requestedAction}=
    useLocalSearchParams<{tab?:string;order_id?:string;review_id?:string;product_id?:string;action?:string}>();
  const ownerId=viewer?.id??'';
  const condominiumId=viewer?.condominium_id??'';
  const market=useMarket();
  // The route keys the panel by its notification or inline-edit target so a new tap
  // initializes the requested tab without an effect-driven state reset.
  const initialTab:Tab=tabs.includes(requestedTab as Tab)?(requestedTab as Tab):"Pedidos";
  const [tab,setTab]=useState<Tab>(initialTab);
  const [sharing,setSharing]=useState(false);
  const handledProductTarget=useRef(false);
  // The referenced order might be older than the first paginated seller page.
  // The server authorizes access only to this shop's owner or the buyer.
  const focusedOrder=useResource<{order:Order}>(
    tab==="Pedidos"&&focusedOrderId&&/^[0-9a-f-]{36}$/i.test(focusedOrderId)
      ?"orders/"+focusedOrderId:null
  );
  const [shop,setShop]=useState<Shop|null>(null);
  const [products,setProducts]=useState<Product[]>([]);
  const [orders,setOrders]=useState<Order[]>([]);
  const [sellerOrderView,setSellerOrderView]=useState<SellerOrderSection>("new");
  const [expandedSellerOrderId,setExpandedSellerOrderId]=useState<string|null>(focusedOrderId??null);
  // Prefer the freshest response after a seller changes status.
  const focusItem=orders.find(o=>o.id===focusedOrderId)??focusedOrder.data?.order;
  const visibleOrders=focusItem
    ? [focusItem,...orders.filter(o=>o.id!==focusItem.id)]
    : orders;
  const orderCounts=sellerOrderCounts(visibleOrders);
  // A notification deep-link initially opens its target's correct stage,
  // but manual tab selection remains in control afterwards.
  const activeSellerOrderView=focusedOrderId&&focusItem?.id===focusedOrderId&&
    expandedSellerOrderId===focusedOrderId
    ?sellerOrderSection(focusItem.status):sellerOrderView;
  const filteredSellerOrders=sellerOrdersInSection(visibleOrders,activeSellerOrderView);
  const [ordersCursor,setOrdersCursor]=useState<string|null>(null);
  const [loadingOlder,setLoadingOlder]=useState(false);
  const historyLoaded=useRef(false);
  const [ordersLoading,setOrdersLoading]=useState(false);
  const [ordersError,setOrdersError]=useState("");
  const [lastOrdersUpdate,setLastOrdersUpdate]=useState<Date|null>(null);
  const [reviews,setReviews]=useState<Review[]>([]);
  const [categories,setCategories]=useState<Category[]>([]);
  const [insight,setInsight]=useState<Insight|null>(null);
  const [insightLoading,setInsightLoading]=useState(false);
  const [insightError,setInsightError]=useState("");
  const [insightRevision,setInsightRevision]=useState(0);
  const [fairs,setFairs]=useState<Fair[]>([]);
  const [applications,setApplications]=useState<FairApplication[]>([]);
  const [fairProducts,setFairProducts]=useState<{id:string;name:string}[]>([]);
  const [period,setPeriod]=useState<7|30|90>(30);
  const [deletion,setDeletion]=useState("");
  const [form,setForm]=useState<ShopForm>(defaultShop);
  const formRef=useRef<ShopForm>(defaultShop);
  const draftScopeRef=useRef<string|null>(null);
  const draftDirtyRef=useRef(false);
  const [draftDirty,setDraftDirty]=useState(false);
  const reloadRevision=useRef(0);
  const [optionPriceDrafts,setOptionPriceDrafts]=useState<Record<string,string>>({});
  const [productForm,setProductForm]=useState<{
    id:string;name:string;description:string;category_id:string;price:string;promo:string;
    stock:string;image_url:string;visibility:Product["visibility"];lead_time:string;option_groups:OptionGroup[];
  }|null>(null);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false);
  const [error,setError]=useState(""),[success,setSuccess]=useState("");
  const updateForm=(key:keyof ShopForm,value:ShopForm[keyof ShopForm])=>{
    const next={...formRef.current,[key]:value};
    formRef.current=next;setForm(next);
    const scope=draftScopeRef.current;
    if(scope){
      draftDirtyRef.current=true;setDraftDirty(true);
      void saveSellerDraft(scope,next).catch(()=>setError("Não foi possível guardar o rascunho neste dispositivo."));
    }
  };
  const clearShopDraft=async()=>{
    const scope=draftScopeRef.current;
    if(scope)await removeSellerDraft(scope);
    draftDirtyRef.current=false;setDraftDirty(false);
  };
  const reload=useCallback(async()=>{
    const revision=++reloadRevision.current;
    setError("");
    try {
      const result=await api.request<{shop:Shop|null;products:Product[]}>("shops/mine");
      const scope=sellerDraftScope(ownerId,condominiumId,result.shop?.id??null);
      const changed=scope!==draftScopeRef.current;
      const saved=changed?parseSellerDraft(await loadSellerDraft(scope)):null;
      if(revision!==reloadRevision.current)return;
      setShop(result.shop);setProducts(result.products);
      const server=result.shop?fromShop(result.shop):defaultShop;
      if(changed){
        draftScopeRef.current=scope;
        draftDirtyRef.current=!!saved;setDraftDirty(!!saved);
        const next=saved?{...saved,is_open:server.is_open}:server;
        formRef.current=next;setForm(next);
      }else if(!draftDirtyRef.current){
        formRef.current=server;setForm(server);
      }else if(result.shop && formRef.current.is_open!==result.shop.is_open){
        const next={...formRef.current,is_open:result.shop.is_open};
        formRef.current=next;setForm(next);
        void saveSellerDraft(scope,next);
      }
      const home=await api.request<{categories:Category[]}>("home");
      if(revision!==reloadRevision.current)return;
      setCategories(home.categories);
      if(!handledProductTarget.current && result.shop){
        const commercial=home.categories.filter(category=>isCommercialProductCategory(category.name));
        if(requestedProductId){
          const target=result.products.find(p=>p.id===requestedProductId);
          if(target){
            handledProductTarget.current=true;
            setOptionPriceDrafts(Object.fromEntries((target.option_groups??[]).flatMap(group=>
              group.options.map(option=>[option.id,formatBRLInput(option.price_cents)]))));
            setProductForm({id:target.id,name:target.name,description:target.description,
              category_id:commercial.some(category=>category.id===target.category_id)?target.category_id:"",
              price:formatBRLInput(target.price_cents),
              promo:target.promo_price_cents==null?"":formatBRLInput(target.promo_price_cents),
              stock:target.stock==null?"":String(target.stock),image_url:target.image_url??"",
              visibility:target.visibility,lead_time:target.lead_time??"",option_groups:target.option_groups??[]});
          }
        }else if(requestedAction==="new_product"){
          handledProductTarget.current=true;
          setOptionPriceDrafts({});
          setProductForm({id:"",name:"",description:"",category_id:commercial[0]?.id??"",
            price:"",promo:"",stock:"",image_url:"",visibility:"available",lead_time:"",option_groups:[]});
        }
      }
    }catch(e){if(revision===reloadRevision.current)setError((e as Error).message);}
    finally{if(revision===reloadRevision.current)setLoading(false);}
  },[api,ownerId,condominiumId,requestedProductId,requestedAction]);
  useFocusEffect(useCallback(()=>{void reload();},[reload]));
  // The seller sees fresh orders while this tab is active, without losing
  // historical pages they explicitly loaded. Cursor remains anchored to the
  // oldest loaded order when new orders arrive during polling.
  const refreshLatestOrders=useCallback(async(reset=false)=>{
    const r=await api.request<OrdersPage>(orderHistoryPath("seller",""));
    if(reset||!historyLoaded.current){
      setOrders(r.orders);
      setOrdersCursor(r.nextCursor);
    }else{
      setOrders(previous=>mergeLatestOrders(r.orders,previous));
    }
    setOrdersError("");
    setLastOrdersUpdate(new Date());
  },[api]);
  useFocusEffect(useCallback(()=>{
    if(tab!=="Pedidos"||!shop?.id)return;
    let active=true;
    historyLoaded.current=false;
    setOrdersLoading(true);setOrdersError("");
    const refresh=async(initial:boolean)=>{
      try{
        const page=await api.request<OrdersPage>(orderHistoryPath("seller",""));
        if(!active)return;
        if(initial||!historyLoaded.current){
          setOrders(page.orders);setOrdersCursor(page.nextCursor);
        }else setOrders(previous=>mergeLatestOrders(page.orders,previous));
        setOrdersError("");setLastOrdersUpdate(new Date());
      }catch(e){if(active)setOrdersError((e as Error).message);}
      finally{if(active&&initial)setOrdersLoading(false);}
    };
    void refresh(true);
    const timer=setInterval(()=>{if(AppState.currentState==="active")void refresh(false);},20000);
    const subscription=AppState.addEventListener("change",state=>{
      if(state==="active")void refresh(false);
    });
    return ()=>{active=false;clearInterval(timer);subscription.remove();};
  },[api,shop?.id,tab]));
  const loadOlderOrders=async()=>{
    if(!ordersCursor||loadingOlder)return;
    setLoadingOlder(true);
    try{
      const page=await api.request<OrdersPage>(orderHistoryPath("seller","",ordersCursor));
      historyLoaded.current=true;
      setOrders(previous=>{
        const seen=new Set(previous.map(o=>o.id));
        return [...previous,...page.orders.filter(o=>!seen.has(o.id))];
      });
      setOrdersCursor(page.nextCursor);
      setOrdersError("");
    }catch(e){setOrdersError((e as Error).message);}
    finally{setLoadingOlder(false);}
  };
  useEffect(()=>{
    if(!shop)return;
    let active=true;
    const task=async()=>{
      try {
        if(tab==="Avaliações"){
          const r=await api.request<{reviews:Review[]}>("shops/mine/reviews");
          if(active)setReviews(r.reviews);
        }else if(tab==="Feiras"){
          const r=await api.request<{fairs:Fair[];products:{id:string;name:string}[];applications:FairApplication[]}>("fairs/seller");
          if(active){setFairs(r.fairs);setFairProducts(r.products);setApplications(r.applications);}
        }
      }catch(e){if(active)setError((e as Error).message);}
    };
    void task();return()=>{active=false;};
  },[api,shop?.id,tab]);
  // Refresh results on focus and period changes. Do not show 30-day data under
  // a 7-day heading while the new response is still loading.
  useFocusEffect(useCallback(()=>{
    if(tab!=="Resultados"||!shop?.id)return;
    let active=true;
    setInsight(null);setInsightError("");setInsightLoading(true);
    void api.request<Insight>("seller/insights?days="+period)
      .then(result=>{if(active)setInsight(result);})
      .catch(error=>{if(active)setInsightError((error as Error).message);})
      .finally(()=>{if(active)setInsightLoading(false);});
    return ()=>{active=false;};
  },[api,shop?.id,tab,period,insightRevision]));
  async function run(task:()=>Promise<unknown>) {
    if(busy)return;
    setBusy(true);setError("");setSuccess("");
    try {await task();await reload();setSuccess("Alterações salvas.");}
    catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  }
  const moderateReview=(id:string,status:"approved"|"rejected")=>{
    void run(async()=>{
      await api.request("shops/mine/reviews/"+id,"PATCH",{status});
      const response=await api.request<{reviews:Review[]}>("shops/mine/reviews");
      setReviews(response.reviews);
    });
  };
  const commercialProductCategories=categories.filter(category=>isCommercialProductCategory(category.name));
  const newProduct=()=>{setOptionPriceDrafts({});setProductForm({id:"",name:"",description:"",category_id:commercialProductCategories[0]?.id??"",
    price:"",promo:"",stock:"",image_url:"",visibility:"available",lead_time:"",option_groups:[]});};
  const editProduct=(p:Product)=>{
    setOptionPriceDrafts(Object.fromEntries((p.option_groups??[]).flatMap(group=>
      group.options.map(option=>[option.id,formatBRLInput(option.price_cents)]))));
    setProductForm({id:p.id,name:p.name,description:p.description,
    category_id:commercialProductCategories.some(category=>category.id===p.category_id)?p.category_id:"",price:formatBRLInput(p.price_cents),
    promo:p.promo_price_cents==null?"":formatBRLInput(p.promo_price_cents),
    stock:p.stock==null?"":String(p.stock),image_url:p.image_url??"",
    visibility:p.visibility,lead_time:p.lead_time??"",option_groups:p.option_groups??[]});};

  const uploadEditorImage = async (target:"product"|"logo_image"|"cover_image") => {
    setBusy(true);setError("");
    try {
      const url=await uploadPicture(api,target==="product"?"product":"shop");
      if(!url)return;
      if(target==="product")setProductForm(p=>p?{...p,image_url:url}:p);
      else {
         updateForm(target,url);
         setSuccess("Imagem pronta. Salve as configurações para publicá-la.");
       }
    }catch(e){setError((e as Error).message);}
    finally{setBusy(false);}
  };
  const saveProduct=()=>run(async()=>{
    if(!productForm) return;
    const p=productForm;
    const price=parseBRLInput(p.price);
    const promo=p.promo.trim()?parseBRLInput(p.promo):null;
    if(!p.name.trim()||!p.category_id||price===null||price<1)
      throw new Error("Preencha nome, categoria e preço válido em reais (ex.: 19,90).");
    if(p.promo.trim()&&(promo===null||promo<1||promo>=price))
      throw new Error("O preço promocional deve ser válido e menor que o original.");
    if(p.stock.trim()&&(!/^\d+$/.test(p.stock)||Number(p.stock)>100000))
      throw new Error("Informe um estoque inteiro entre 0 e 100.000.");
    const option_groups=p.option_groups.map(group=>({...group,
      options:group.options.map(option=>{
        const amount=parseBRLInput(optionPriceDrafts[option.id]??formatBRLInput(option.price_cents),1_000_000);
        if(amount===null)throw new Error("Informe um preço adicional válido em reais (ex.: 2,50).");
        return {...option,price_cents:amount};
      }),
    }));
    const valid=optionGroupsSchema.safeParse(option_groups);
    if(!valid.success)throw new Error("Confira as opções: os limites mínimo e máximo precisam ser válidos e o mínimo não pode superar o máximo.");
    const data={name:p.name,description:p.description,category_id:p.category_id,
      price_cents:price,promo_price_cents:promo,
      stock:p.stock.trim()?Number(p.stock):null,image_url:p.image_url||null,
      visibility:p.visibility,lead_time:p.lead_time,option_groups};
    await api.request(p.id?"products/"+p.id:"products",p.id?"PATCH":"POST",data);
    setProductForm(null);
  });
  return <Screen title="Painel do vendedor" back>
    <T heading style={{fontSize:27}}>Minha loja</T>
    <T style={{color:colors.muted}}>Gerencie seus produtos, pedidos e resultados no aplicativo.</T>
    <ErrorBox message={error}/>
    {!!success&&<T style={{color:colors.green}}>{success}</T>}
    {loading?<SkeletonSellerPanel/>:!shop?<Card>
      <T heading style={{fontSize:22}}>Comece a vender</T>
      {draftDirty&&<T style={{color:colors.muted}}>Cadastro em rascunho: os campos preenchidos foram guardados neste dispositivo.</T>}
      <T>Cadastre sua loja para vender aos vizinhos do condomínio.</T>
      <Field label="Nome da loja" value={form.name} onChangeText={v=>updateForm("name",v)}/>
      <Field label="Descrição" value={form.description} onChangeText={v=>updateForm("description",v)} multiline/>
      <Field label="WhatsApp com DDD" value={form.whatsapp} onChangeText={v=>updateForm("whatsapp",v)} keyboardType="phone-pad"/>
      <Button title="Criar minha loja" busy={busy} onPress={()=>void run(async()=>{
        await api.request("shops/mine","POST",{name:form.name,description:form.description,
          whatsapp:form.whatsapp,accept_guidelines:true});
        await clearShopDraft();
      })}/>
      <T style={{color:colors.muted,fontSize:12}}>Ao criar sua loja você concorda com as diretrizes de vendas da comunidade.</T>
    </Card>:<>
      <View style={line}>
        <T bold style={{fontSize:19}}>{shop.name}</T>
        <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
          <T bold style={{color:shop.is_open?"#166D4A":colors.muted}}>
            {shop.is_open?"Loja aberta":"Loja fechada"}
          </T>
          <Switch value={shop.is_open} disabled={busy||shop.status!=="approved"}
            accessibilityLabel={shop.is_open?"Fechar loja":"Abrir loja"}
            onValueChange={is_open=>void run(async()=>{
              await api.request("shops/mine/status","PATCH",{is_open});
              await market.home.reload();
            })}/>
        </View>
        {shop.status==="approved"&&<View style={{flexDirection:"row",flexWrap:"wrap",gap:8,paddingTop:2}}>
          <Pressable
            accessibilityRole="button"
            onPress={()=>router.push({pathname:"/loja/[id]",params:{id:shop.id}})}
            style={{
              flexDirection:"row",alignItems:"center",justifyContent:"center",gap:6,
              minHeight:36,borderWidth:1,borderColor:colors.line,borderRadius:99,
              backgroundColor:"#FFFCF8",paddingVertical:7,paddingHorizontal:12,
            }}
          >
            <Eye size={15} color={colors.ink}/>
            <T bold style={{fontSize:12}}>Ver minha loja</T>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={()=>setSharing(true)}
            style={{
              flexDirection:"row",alignItems:"center",justifyContent:"center",gap:6,
              minHeight:36,borderWidth:1,borderColor:"#EAD7BF",borderRadius:99,
              backgroundColor:"#FFF6DF",paddingVertical:7,paddingHorizontal:12,
            }}
          >
            <Share2 size={15} color="#5D4325"/>
            <T bold style={{fontSize:12,color:"#5D4325"}}>Compartilhar loja</T>
          </Pressable>
        </View>}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{gap:8}}>
        {tabs.map(t=><Pressable key={t} onPress={()=>{setTab(t);setError("");setSuccess("");setProductForm(null);}}
          style={{paddingHorizontal:15,paddingVertical:12,borderRadius:22,backgroundColor:t===tab?colors.ink:"#ECE8DF"}}>
          <T bold style={{color:t===tab?"white":colors.ink}}>{t}</T>
        </Pressable>)}
      </ScrollView>
      {tab==="Pedidos"&&<View style={{gap:12}}>
        <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:10}}>
          <T style={{color:colors.muted,fontSize:12}}>
            {lastOrdersUpdate?"Atualizado às "+lastOrdersUpdate.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"}):"Aguardando pedidos"}
          </T>
          <Button title="Atualizar" secondary busy={ordersLoading} onPress={()=>{
            setOrdersLoading(true);
            void refreshLatestOrders()
              .catch(e=>setOrdersError((e as Error).message))
              .finally(()=>setOrdersLoading(false));
          }}/>
        </View>
        {!!ordersError&&<ErrorBox message={"Não foi possível atualizar os pedidos: "+ordersError}/>}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          accessibilityLabel="Etapas dos pedidos"
          contentContainerStyle={{gap:8,paddingVertical:3}}>
          {sellerOrderSections.map(section=>
            <Pressable key={section.key} accessibilityRole="button"
              accessibilityState={{selected:activeSellerOrderView===section.key}}
              accessibilityLabel={section.label+" ("+orderCounts[section.key]+")"}
              onPress={()=>{setSellerOrderView(section.key);setExpandedSellerOrderId(null);}}
              style={{
                paddingHorizontal:15,paddingVertical:11,borderRadius:16,
                flexDirection:"row",alignItems:"center",gap:8,
                backgroundColor:activeSellerOrderView===section.key?colors.ink:"#EEEAE3",
              }}>
              <T bold style={{fontSize:13,color:activeSellerOrderView===section.key?"white":colors.ink}}>{section.label}</T>
              <View style={{
                borderRadius:99,paddingHorizontal:7,paddingVertical:2,
                backgroundColor:activeSellerOrderView===section.key?"#484943":"#FFFFFF",
              }}>
                <T bold style={{fontSize:12,color:activeSellerOrderView===section.key?"white":colors.ink}}>
                  {orderCounts[section.key]}
                </T>
              </View>
            </Pressable>
          )}
        </ScrollView>
        <T style={{fontSize:11,color:colors.muted}}>Quantidades dos pedidos carregados.</T>
        {ordersLoading&&!lastOrdersUpdate?<SkeletonOrderList count={2}/>:
          !ordersError&&!filteredSellerOrders.length?
            <Empty title="Nenhum pedido nesta etapa"
              body={activeSellerOrderView==="new"?"Os novos pedidos aparecerão aqui.":activeSellerOrderView==="ongoing"?"Os pedidos confirmados aparecerão aqui.":"Pedidos concluídos e cancelados aparecerão aqui."}/>:
          filteredSellerOrders.map(o=>{
            const expanded=expandedSellerOrderId===o.id;
            return <View key={o.id}
              style={o.id===focusedOrderId?{...line,borderColor:colors.orange,borderWidth:2}:line}>
              <Pressable accessibilityRole="button"
                accessibilityLabel={(expanded?"Ocultar":"Ver")+" detalhes do pedido #"+o.code}
                accessibilityState={{expanded}}
                onPress={()=>setExpandedSellerOrderId(current=>current===o.id?null:o.id)}
                style={{gap:9}}>
                <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:10}}>
                  <T bold style={{fontSize:17}}>Pedido #{o.code}</T>
                  <T bold style={{fontSize:12,color:o.status==="completed"?colors.green:colors.orange}}>
                    {o.status==="awaiting_confirmation"?"Aguardando confirmação":o.status==="confirmed"?"Confirmado":o.status==="completed"?"Concluído":"Cancelado"}
                  </T>
                </View>
                <T style={{color:colors.muted,fontSize:13}}>
                  {(o.buyer_name||"Morador")+" · "+(o.fulfillment==="delivery"?o.tower+" · Ap. "+o.apartment:"Retirada")}
                </T>
                <T numberOfLines={2} style={{fontSize:14}}>
                  {o.items.slice(0,2).map(item=>item.quantity+"× "+item.name).join(" · ")}
                  {o.items.length>2?" · +"+(o.items.length-2)+" item(ns)":""}
                </T>
                <View style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:10}}>
                  <T style={{fontSize:11,color:colors.muted}}>
                    {new Date(o.created_at).toLocaleString("pt-BR",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})}
                  </T>
                  <T bold style={{fontSize:17}}>{money(o.total_cents)}</T>
                </View>
                <T bold style={{fontSize:12,color:colors.orange}}>
                  {expanded?"Ocultar detalhes":"Ver detalhes"}
                </T>
              </Pressable>
              {o.status==="awaiting_confirmation"&&<Button
                title="Confirmar pedido" busy={busy}
                onPress={()=>void run(async()=>{
                  await api.request("orders/"+o.id,"PATCH",{status:"confirmed"});
                  await refreshLatestOrders();
                  if(focusedOrderId===o.id)await focusedOrder.reload().catch(()=>{});
                })}/>}
              {o.status==="confirmed"&&<Button
                title="Concluir pedido" busy={busy}
                onPress={()=>void run(async()=>{
                  await api.request("orders/"+o.id,"PATCH",{status:"completed"});
                  await refreshLatestOrders();
                  if(focusedOrderId===o.id)await focusedOrder.reload().catch(()=>{});
                })}/>}
              {expanded&&<View style={{gap:11,borderTopWidth:1,borderColor:colors.line,paddingTop:12}}>
                {sellerOrderDetails(o).map((detail,i)=><T key={"detail-"+i}>{detail}</T>)}
                <T bold>Itens do pedido</T>
                {o.items.map((item,i)=><View key={i}
                  style={{gap:4,paddingVertical:7,borderTopWidth:1,borderColor:colors.line}}>
                  <T bold>{item.quantity} × {item.name} · {money(item.unit_price_cents*item.quantity)}</T>
                  {sellerItemDetails(item).map((detail,j)=>
                    <T key={j} style={{color:colors.muted}}>{detail}</T>)}
                </View>)}
                <View style={{borderTopWidth:1,borderColor:colors.line,paddingTop:9,gap:4}}>
                  <T>Subtotal: {money(o.subtotal_cents??o.total_cents)}</T>
                  {o.fulfillment==="delivery"&&<T>Taxa de entrega: {money(o.delivery_fee_cents??0)}</T>}
                  <T bold>Total: {money(o.total_cents)}</T>
                </View>
                {["awaiting_confirmation","confirmed"].includes(o.status)&&
                  <Button title="Cancelar pedido" secondary busy={busy}
                    onPress={()=>Alert.alert("Cancelar pedido?","Esta ação altera o status do pedido.",[
                      {text:"Voltar",style:"cancel"},
                      {text:"Cancelar pedido",style:"destructive",onPress:()=>void run(async()=>{
                        await api.request("orders/"+o.id,"PATCH",{status:"cancelled"});
                        await refreshLatestOrders();
                        if(focusedOrderId===o.id)await focusedOrder.reload().catch(()=>{});
                      })},
                    ])}/>}
              </View>}
            </View>;
          })}
        {!!ordersCursor&&<Button title={loadingOlder?"Carregando pedidos...":"Ver pedidos anteriores"}
          disabled={loadingOlder||busy} secondary onPress={()=>void loadOlderOrders()}/>}
      </View>}
      {tab==="Produtos"&&(productForm?<Card>
        <T heading style={{fontSize:21}}>{productForm.id?"Editar produto":"Novo produto"}</T>
        <Field label="Nome" value={productForm.name} onChangeText={v=>setProductForm(p=>p?{...p,name:v}:p)}/>
        <Field label="Descrição" value={productForm.description} onChangeText={v=>setProductForm(p=>p?{...p,description:v}:p)} multiline/>
        <T bold>Categoria</T>
        <View style={{flexDirection:"row",flexWrap:"wrap",gap:7}}>
          {commercialProductCategories.map(c=><Pressable key={c.id} style={{padding:10,borderRadius:12,backgroundColor:c.id===productForm.category_id?colors.yellow:"white"}}
            onPress={()=>setProductForm(p=>p?{...p,category_id:c.id}:p)}><T>{c.name}</T></Pressable>)}
        </View>
        <T style={{color:colors.muted,fontSize:12}}>Desapego é exclusivo para anúncios gratuitos entre moradores. Use a área Desapego, não o catálogo da loja.</T>
        <Field label="Preço (R$)" keyboardType="decimal-pad" value={productForm.price} onChangeText={v=>setProductForm(p=>p?{...p,price:v}:p)}/>
        <Field label="Preço promocional (R$)" keyboardType="decimal-pad" value={productForm.promo} onChangeText={v=>setProductForm(p=>p?{...p,promo:v}:p)}/>
        <Field label="Estoque (vazio = ilimitado)" keyboardType="number-pad" value={productForm.stock} onChangeText={v=>setProductForm(p=>p?{...p,stock:v}:p)}/>
        <Field label="Prazo de preparo" value={productForm.lead_time} onChangeText={v=>setProductForm(p=>p?{...p,lead_time:v}:p)}/>
        <Picture path={productForm.image_url} label="Foto do produto" height={170}/>
        <Button title="Selecionar foto" secondary busy={busy} onPress={()=>void uploadEditorImage("product")}/>
        <T heading style={{fontSize:19}}>Personalização do produto</T>
        <T style={{color:colors.muted}}>Adicione grupos como tamanho, sabores ou adicionais, com preços opcionais.</T>
        {productForm.option_groups.map((g,gi)=><View key={g.id} style={line}>
          <Field label={"Nome do grupo "+(gi+1)} value={g.name}
            onChangeText={v=>setProductForm(p=>p?{...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,name:v}:x)}:p)}/>
          <View style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center"}}>
            <T>Escolha obrigatória</T>
            <Switch value={g.required} onValueChange={v=>setProductForm(p=>p?{...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,required:v,min_select:v?Math.max(1,x.min_select??0):0}:x)}:p)}/>
          </View>
          <View style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center"}}>
            <T>Permitir várias escolhas</T>
            <Switch value={g.multiple} onValueChange={v=>setProductForm(p=>p?{...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,multiple:v,max_select:v?undefined:1,allow_quantity:v?x.allow_quantity:false,min_select:v?x.min_select:Math.min(1,x.min_select??(x.required?1:0))}:x)}:p)}/>
          </View>
          {g.multiple&&<>
            <View style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center"}}>
              <T>Permitir quantidade por opção</T>
              <Switch value={g.allow_quantity??false} onValueChange={v=>setProductForm(p=>p?{...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,allow_quantity:v,max_select:undefined}:x)}:p)}/>
            </View>
            <View style={{flexDirection:"row",gap:12}}>
              <View style={{flex:1}}><Field label="Mínimo de escolhas" keyboardType="number-pad"
                value={String(g.min_select??(g.required?1:0))}
                onChangeText={v=>{
                  const digits=v.replace(/\D/g,"");
                  const parsed=digits?Math.min(99,Number(digits)):0;
                  setProductForm(p=>p?{...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,min_select:parsed}:x)}:p);
                }}/></View>
              <View style={{flex:1}}><Field label="Máximo de escolhas" keyboardType="number-pad"
                value={String(g.max_select??selectionBounds(g).max)}
                onChangeText={v=>{
                  const digits=v.replace(/\D/g,"");
                  const parsed=digits?Math.min(99,Number(digits)):undefined;
                  setProductForm(p=>p?{...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,max_select:parsed}:x)}:p);
                }}/></View>
            </View>
          </>}
          {g.options.map((o,oi)=><View key={o.id} style={{gap:8}}>
            <Field label={"Opção "+(oi+1)} value={o.name} onChangeText={v=>setProductForm(p=>p?{
              ...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,options:x.options.map(a=>a.id===o.id?{...a,name:v}:a)}:x)
            }:p)}/>
            <Field label="Preço adicional (R$)" keyboardType="decimal-pad"
              value={optionPriceDrafts[o.id]??formatBRLInput(o.price_cents)}
              onChangeText={v=>setOptionPriceDrafts(previous=>({...previous,[o.id]:v}))}/>
            <View style={{flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
              <T>Ingrediente disponível</T>
              <Switch value={o.available!==false} onValueChange={v=>setProductForm(p=>p?{
                ...p,option_groups:p.option_groups.map(x=>x.id===g.id?{...x,options:x.options.map(a=>a.id===o.id?{...a,available:v}:a)}:x)
              }:p)}/>
            </View>
            <Button title="Remover opção" secondary disabled={g.options.length<=1}
              onPress={()=>setProductForm(p=>p?{...p,
                option_groups:p.option_groups.map(x=>x.id===g.id?{...x,options:x.options.filter(a=>a.id!==o.id)}:x)
              }:p)}/>
          </View>)}
          <Button title="Adicionar opção" secondary disabled={g.options.length>=15}
            onPress={()=>setProductForm(p=>p?{...p,
              option_groups:p.option_groups.map(x=>x.id===g.id?{...x,
                options:[...x.options,{id:randomUUID(),name:"",price_cents:0}]}:x)
            }:p)}/>
          <Button title="Remover grupo" secondary onPress={()=>setProductForm(p=>p?{
            ...p,option_groups:p.option_groups.filter(x=>x.id!==g.id)
          }:p)}/>
        </View>)}
        <Button title="Adicionar grupo" secondary disabled={productForm.option_groups.length>=8}
          onPress={()=>setProductForm(p=>p?{...p,
            option_groups:[...p.option_groups,{id:randomUUID(),name:"",required:false,multiple:false,
              options:[{id:randomUUID(),name:"",price_cents:0}]}]
          }:p)}/>
        <T bold>Disponibilidade</T>
        {(["available","unavailable","hidden"] as const).map(v=><Pressable key={v}
          onPress={()=>setProductForm(p=>p?{...p,visibility:v}:p)} style={{...line,backgroundColor:productForm.visibility===v?"#FFF1C9":"white"}}>
          <T>{v==="available"?"Disponível":v==="unavailable"?"Indisponível":"Oculto"}</T>
        </Pressable>)}
        <Button title="Salvar produto" busy={busy} onPress={saveProduct}/>
        <Button title="Cancelar edição" secondary onPress={()=>setProductForm(null)}/>
      </Card>:<>
        <Button title="Cadastrar produto" onPress={newProduct}/>
        {products.map(p=><View key={p.id} style={line}>
          <View style={{flexDirection:"row",gap:12}}>
            <View style={{width:85}}><Picture path={p.image_url} label={p.name} height={85}/></View>
            <View style={{flex:1,gap:5}}>
              <T bold>{p.name}</T><T>{money(p.promo_price_cents??p.price_cents)}</T>
              <T style={{color:colors.muted}}>{p.visibility==="available"?"Disponível":p.visibility==="hidden"?"Oculto":"Indisponível"}</T>
            </View>
          </View>
          <Button title="Editar produto" secondary onPress={()=>editProduct(p)}/>
          <Button title="Excluir produto" secondary onPress={()=>Alert.alert("Excluir produto?",p.name,[
            {text:"Voltar",style:"cancel"},{text:"Excluir",style:"destructive",onPress:()=>void run(async()=>{
              await api.request("products/"+p.id,"DELETE",{confirmation:"EXCLUIR PRODUTO"});
            })}])}/>
        </View>)}
      </>)}
      {tab==="Avaliações"&&<SellerReviewRows reviews={reviews} busy={busy} onModerate={moderateReview} focusReviewId={focusedReviewId}/>}
      {tab==="Pedidos"&&!!focusedOrder.error&&<ErrorBox message={"Não foi possível abrir o pedido: "+focusedOrder.error}/>}

      {tab==="Minha loja"&&<Card>
        <T heading style={{fontSize:21}}>Dados da loja</T>
        {draftDirty&&<View style={{backgroundColor:"#FFF5D9",padding:12,borderRadius:12,gap:8}}>
          <T bold>Alterações não salvas</T>
          <T>Seu rascunho está guardado neste dispositivo. Salve as configurações para publicar.</T>
          <Button title="Descartar alterações" secondary disabled={busy} onPress={()=>Alert.alert("Descartar alterações?","O formulário voltará às configurações publicadas.",[
            {text:"Manter rascunho",style:"cancel"},
            {text:"Descartar",style:"destructive",onPress:()=>void (async()=>{await clearShopDraft();await reload();})()}
          ])}/>
        </View>}
        <Field label="Nome" value={form.name} onChangeText={v=>updateForm("name",v)}/>
        <Field label="Descrição" value={form.description} onChangeText={v=>updateForm("description",v)} multiline/>
        <Field label="WhatsApp" value={form.whatsapp} onChangeText={v=>updateForm("whatsapp",v)} keyboardType="phone-pad"/>
        <T bold>Logotipo</T><Picture path={form.logo_image} label="Logo da loja" height={130}/>
        <Button title="Trocar logo" secondary busy={busy} onPress={()=>void uploadEditorImage("logo_image")}/>
        <T bold>Capa</T><Picture path={form.cover_image} label="Capa da loja" height={160}/>
        <Button title="Trocar capa" secondary busy={busy} onPress={()=>void uploadEditorImage("cover_image")}/>
        <View style={{
          backgroundColor:form.is_public?"#EFF9F3":"#FFFAF0",
          borderColor:form.is_public?"#C5E7D4":"#EAD7BF",
          borderWidth:1,borderRadius:14,padding:13,gap:6,
        }}>
          <View style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:10}}>
            <T bold style={{flex:1}}>Loja pública</T>
            <Switch value={form.is_public} onValueChange={v=>{
              updateForm("is_public",v);
              setSuccess(v
                ?"Loja pública selecionada: qualquer pessoa com o link poderá visualizar seus itens, mas somente moradores do condomínio podem comprar. Salve para aplicar."
                :"Loja privada selecionada: somente moradores do condomínio poderão visualizar e comprar. Salve para aplicar.");
            }}/>
          </View>
          <T style={{fontSize:12,color:colors.muted,lineHeight:17}}>
            Quando ativada, qualquer pessoa com o link pode visualizar sua loja e produtos, mas somente moradores do condomínio podem comprar.
          </T>
        </View>
        {(["delivery_enabled","pickup_enabled"] as const).map(key=>
          <View key={key} style={{flexDirection:"row",justifyContent:"space-between",alignItems:"center"}}>
            <T bold>{key==="delivery_enabled"?"Aceita entregas":"Aceita retirada"}</T>
            <Switch value={form[key]} onValueChange={v=>updateForm(key,v)}/>
          </View>)}
        <Field label="Taxa de entrega (R$)" keyboardType="decimal-pad" value={form.delivery_fee_cents} onChangeText={v=>updateForm("delivery_fee_cents",v)}/>
        <Field label="Prazo" value={form.lead_time} onChangeText={v=>updateForm("lead_time",v)}/>
        <Field label="Instruções para retirada" value={form.pickup_instructions} onChangeText={v=>updateForm("pickup_instructions",v)} multiline/>
        <T bold>Formas de pagamento</T>
        {(["pix","credit_card","debit_card","cash"] as PaymentMethod[]).map(m=><Pressable key={m}
          onPress={()=>updateForm("payment_methods",form.payment_methods.includes(m)?form.payment_methods.filter(x=>x!==m):[...form.payment_methods,m])}
          style={{flexDirection:"row",alignItems:"center",gap:10,padding:8}}>
          <View style={{width:19,height:19,borderRadius:4,backgroundColor:form.payment_methods.includes(m)?colors.orange:"transparent",borderWidth:1,borderColor:colors.orange}}/>
          <T>{PAYMENT_LABELS[m]}</T>
        </Pressable>)}
        <Button title="Salvar configurações" busy={busy} onPress={()=>void run(async()=>{
          const fee=parseBRLInput(form.delivery_fee_cents,1_000_000);
          if(fee===null)throw new Error("Informe uma taxa de entrega válida em reais.");
          await api.request("shops/mine","PATCH",{
            ...form,logo_image:form.logo_image||null,cover_image:form.cover_image||null,
            delivery_fee_cents:fee,
          });
          await clearShopDraft();
        })}/>
        <T heading style={{fontSize:21}}>Excluir minha loja</T>
        <T style={{color:colors.muted}}>Esta operação é irreversível. Pedidos em andamento precisam estar concluídos ou cancelados.</T>
        <Field label="Digite EXCLUIR LOJA para confirmar" value={deletion} onChangeText={setDeletion}/>
        <Button title="Excluir loja definitivamente" secondary busy={busy} disabled={deletion!=="EXCLUIR LOJA"}
          onPress={()=>Alert.alert("Excluir loja definitivamente?","Os produtos deixarão de aparecer no marketplace.",[
            {text:"Manter loja",style:"cancel"},
            {text:"Excluir",style:"destructive",onPress:()=>void run(async()=>{
              await api.request("shops/mine","DELETE",{confirmation:"EXCLUIR LOJA"});
              await clearShopDraft();
              draftScopeRef.current=null;
              formRef.current=defaultShop;setForm(defaultShop);
              setShop(null);setProducts([]);setDeletion("");
            })},
          ])}/>
      </Card>}
      {tab==="Resultados"&&<View style={{gap:14}}>
        <T heading style={{fontSize:23}}>Inteligência da loja</T>
        <View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>{([7,30,90] as const).map(n=><Pressable
          key={n} accessibilityRole="button" accessibilityState={{selected:period===n}}
          onPress={()=>setPeriod(n)}
          style={{paddingHorizontal:14,paddingVertical:11,borderRadius:13,borderWidth:1,
            borderColor:period===n?colors.orange:colors.line,backgroundColor:period===n?colors.yellow:colors.card}}>
          <T bold={period===n}>{n} dias</T>
        </Pressable>)}</View>
        <Button title="Atualizar resultados" secondary onPress={()=>setInsightRevision(n=>n+1)}/>
        {insightError?<ErrorBox message={insightError} retry={()=>setInsightRevision(n=>n+1)}/>:null}
        {insightLoading?<SkeletonInsights/>:
          insight&&insight.days===period?<><Card style={{gap:8}}>
            <T>Pedidos recebidos: {insight.summary.orders_total}</T>
            <T>Aguardando confirmação: {insight.summary.awaiting}</T>
            <T>Confirmados: {insight.summary.confirmed}</T>
            <T>Cancelados: {insight.summary.cancelled}</T>
            <T>Concluídos: {insight.summary.completed}</T>
            <T bold>Valor dos pedidos concluídos: {money(Number(insight.summary.completed_cents))}</T>
            <T>Ticket médio concluído: {money(Number(insight.summary.average_cents))}</T>
          </Card>
          <DailySalesChart key={period} daily={insight.daily} period={period}/>
          <T heading style={{fontSize:21}}>Produtos mais pedidos e concluídos</T>
          {insight.topProducts.length?
            insight.topProducts.map(x=><View key={x.product_id} style={line}>
              <T>{x.name} · {x.units} unidades</T>
            </View>):
            <T style={{color:colors.muted}}>Nenhum produto em pedidos concluídos neste período.</T>}
        </>:!insightError?<Empty title="Resultados indisponíveis"
          body="Abra uma loja aprovada para consultar seus indicadores."/>:null}
      </View>}
      {tab==="Feiras"&&(fairs.length?fairs.map(f=><View key={f.id} style={line}>
        <T bold>{f.title}</T><T>Até {new Date(f.ends_at).toLocaleDateString("pt-BR")}</T>
        {fairProducts.map(p=>{
          const exists=applications.find(a=>a.fair_id===f.id&&a.product_id===p.id);
          return <View key={p.id} style={{gap:6}}>
            <T>{p.name} · {exists?exists.status:"Não inscrito"}</T>
            <Button title={exists?"Retirar inscrição":"Inscrever produto"} secondary busy={busy}
              onPress={()=>void run(async()=>{
                if(exists)await api.request("fairs/"+f.id+"/applications/"+p.id,"DELETE");
                else await api.request("fairs/"+f.id+"/applications","POST",{product_id:p.id});
                const result=await api.request<{applications:FairApplication[]}>("fairs/seller");
                setApplications(result.applications);
              })}/>
          </View>;
        })}
      </View>):<Empty title="Nenhuma feira disponível" body="Quando houver uma feira aberta, ela aparecerá aqui."/>)}
    </>}
    {!!shop&&<ShopShareSheet visible={sharing} onClose={()=>setSharing(false)}
      shopName={shop.name}
      url={api.web(viewer?.condominium_slug?"/"+encodeURIComponent(viewer.condominium_slug)+"/loja/"+encodeURIComponent(shop.slug):"/loja/"+encodeURIComponent(shop.slug))}
      isOwner={shop.status==="approved"}
      isPublic={Boolean(shop.is_public)}
      publicBusy={busy}
      onTogglePublic={is_public=>void run(async()=>{
        await api.request("shops/mine/status","PATCH",{is_public});
        setSuccess(is_public
          ?"Loja pública ativada: qualquer pessoa com o link pode visualizar seus itens, mas somente moradores do condomínio podem comprar."
          :"Loja privada: somente moradores do condomínio podem visualizar e comprar.");
      })}/>}
  </Screen>;
}
