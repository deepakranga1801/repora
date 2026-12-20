<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Quotation;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class QuotationApiController extends Controller
{
    public function index(Request $request)
    {
        $sort = $request->input('sort', 'id');
        return DB::select("select * from quotations order by $sort");
    }

    public function show(Quotation $quotation)
    {
        return $quotation->load('proposals');
    }

    public function paymentWebhook(Request $request)
    {
        return response()->noContent();
    }
}
