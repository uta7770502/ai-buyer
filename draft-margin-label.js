function salesTargetLabel(row){
 const {salePriceJpy:price,finalProfitJpy:profit}=row;
 if(row.supplierQuoteVerified!==true||row.cjFreightVerified!==true||row.assumptionsReady!==true||
    !Number.isSafeInteger(price)||price<=0||!Number.isSafeInteger(profit))return '未確認';
 // Compare the unrounded yen amounts even when the displayed percentage rounds up.
 if(BigInt(profit)*100n>=BigInt(price)*25n)return '利益条件OK・商品条件を満たせば個別確認不要';
 if(BigInt(profit)*100n>=BigInt(price)*15n)return '15%以上25%未満・登録のたびに商品別承認が必要';
 return '15%未満・強制見送り';
}
