<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class Quotation extends Model
{
    protected $fillable = ['inquiry_id', 'premium'];
    public function inquiry() { return $this->belongsTo(Inquiry::class); }
    public function proposals() { return $this->hasMany(Proposal::class); }
}
