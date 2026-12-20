<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class Proposal extends Model
{
    protected $fillable = ['quotation_id', 'status', 'premium'];
    public function quotation() { return $this->belongsTo(Quotation::class); }
    public function policy() { return $this->hasOne(Policy::class); }
}
